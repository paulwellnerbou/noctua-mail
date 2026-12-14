// Runs only under `bun run test:dom`, which preloads lib/testSetupDom.ts.
import { afterEach, describe, expect, it } from "bun:test";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useState } from "react";
import type { Account } from "@/lib/data";
import { useAccountController, type UseAccountControllerParams } from "./useAccountController";

afterEach(cleanup);

type LeaveOpenMail = UseAccountControllerParams["leaveOpenMail"];

const account = (id: string) => ({ id, name: id, email: `${id}@example.test` }) as Account;

const jsonResponse = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });

const ignore = () => {};

/** What these tests do not look at. The hook needs it to keep its identity between renders. */
const otherParams = {
  accountFolders: [],
  activeFolderId: "",
  deletingFolderIds: new Set<string>(),
  readErrorMessage: async () => "error",
  reportError: ignore,
  runSyncJob: async () => ({}),
  setFolders: ignore,
  setAuthState: ignore,
  setCurrentUser: ignore,
  setInitialDataReady: ignore,
  setInitialFoldersLoadedAccountId: ignore,
  setSessionTtlSeconds: ignore,
  setMessages: ignore,
  setMessagesPage: ignore,
  setHasMoreMessages: ignore,
  setTotalMessages: ignore,
  setActiveMessageId: ignore,
  setViewMessage: ignore,
  setActiveFolderId: ignore,
  setQuery: ignore,
  setSearchScope: ignore,
  setSearchFields: ignore,
  setSearchBadges: ignore,
  setActiveVirtualFolderId: ignore,
  defaultSearchFields: {},
  defaultSearchBadges: {},
  setLastFolderId: ignore,
  setMessageListError: ignore,
  setExceptionEntries: ignore,
  setManageOpen: ignore,
  setManageTab: ignore,
  setEditingAccount: ignore,
  setDeletingFolderIds: ignore
} as unknown as Omit<
  UseAccountControllerParams,
  | "activeAccountId"
  | "setActiveAccountId"
  | "accounts"
  | "setAccounts"
  | "apiFetch"
  | "refreshFolders"
  | "leaveOpenMail"
  | "onSwitchNotMade"
>;

/** A server with the accounts acc-a, acc-b and acc-c, of which acc-a is active. */
async function renderController(
  leaveOpenMail: LeaveOpenMail,
  /** Answers a switch in place of the server, which answers itself on undefined. */
  switchResponse?: (accountId: string) => Response | undefined | Promise<Response | undefined>
) {
  let switchesNotMade = 0;
  const onSwitchNotMade = () => {
    switchesNotMade += 1;
  };
  const switches: string[] = [];
  /** Requests for an account the session is not in, which the server refuses. */
  const foreignRequests: string[] = [];
  const folderRefreshes: Array<string | undefined> = [];
  let serverAccounts = [account("acc-a"), account("acc-b"), account("acc-c")];
  let sessionAccountId = "acc-a";
  const apiFetch: UseAccountControllerParams["apiFetch"] = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === "/api/auth/me") return jsonResponse({ accountId: sessionAccountId });
    if (url === "/api/auth/switch-account") {
      const { accountId } = JSON.parse(String(init?.body)) as { accountId: string };
      const response = await switchResponse?.(accountId);
      if (response) return response;
      sessionAccountId = accountId;
      switches.push(sessionAccountId);
      return jsonResponse({ ok: true, accountId: sessionAccountId });
    }
    if (method === "DELETE") {
      serverAccounts = serverAccounts.filter((item) => !url.includes(item.id));
      return jsonResponse({ ok: true });
    }
    if (method === "POST" && url === "/api/accounts") {
      serverAccounts = [...serverAccounts, account("acc-new")];
      return jsonResponse({ id: "acc-new" });
    }
    if (url === "/api/accounts") return jsonResponse(serverAccounts);
    if (!url.includes(sessionAccountId)) foreignRequests.push(url);
    return jsonResponse([]);
  };
  const refreshFolders: UseAccountControllerParams["refreshFolders"] = async (accountId) => {
    folderRefreshes.push(accountId);
    return [];
  };
  const { result } = renderHook(() => {
    const [activeAccountId, setActiveAccountId] = useState("acc-a");
    const [accounts, setAccounts] = useState(serverAccounts);
    const controller = useAccountController({
      ...otherParams,
      activeAccountId,
      setActiveAccountId,
      accounts,
      setAccounts,
      apiFetch,
      refreshFolders,
      leaveOpenMail,
      onSwitchNotMade
    });
    return { activeAccountId, ...controller };
  });
  await act(async () => {});
  return {
    result,
    switches,
    foreignRequests,
    folderRefreshes,
    sessionAccountId: () => sessionAccountId,
    switchesNotMade: () => switchesNotMade
  };
}

describe("switching accounts while a mail is being written", () => {
  it("switches once the mail is saved, and then lets go of it", async () => {
    const saved = Promise.withResolvers<() => void>();
    let releases = 0;
    const { result, switches } = await renderController(() => saved.promise);

    await act(async () => {
      void result.current.switchAccount("acc-b");
    });
    expect(switches).toEqual([]);
    expect(result.current.activeAccountId).toBe("acc-a");

    await act(async () => saved.resolve(() => (releases += 1)));
    expect(switches).toEqual(["acc-b"]);
    expect(result.current.activeAccountId).toBe("acc-b");
    expect(releases).toBe(1);
  });

  it("stays in the account when the mail has to stay open", async () => {
    const { result, switches, switchesNotMade } = await renderController(async () => null);
    let switched: boolean | undefined;
    await act(async () => {
      switched = await result.current.switchAccount("acc-b");
    });
    expect(switched).toBe(false);
    expect(switchesNotMade()).toBe(1);
    expect(switches).toEqual([]);
    expect(result.current.activeAccountId).toBe("acc-a");
  });

  it("switches once, to the account asked for last", async () => {
    const saved = Promise.withResolvers<() => void>();
    const { result, switches, switchesNotMade } = await renderController(() => saved.promise);
    await act(async () => {
      void result.current.switchAccount("acc-b");
      void result.current.switchAccount("acc-c");
      void result.current.switchAccount("acc-c");
    });
    await act(async () => saved.resolve(ignore));
    expect(switches).toEqual(["acc-c"]);
    expect(result.current.activeAccountId).toBe("acc-c");
    expect(switchesNotMade()).toBe(0);
  });

  it("stays when the current account is picked again while the mail is saved", async () => {
    const saved = Promise.withResolvers<() => void>();
    let releases = 0;
    const { result, switches } = await renderController(() => saved.promise);
    await act(async () => {
      void result.current.switchAccount("acc-b");
      void result.current.switchAccount("acc-a");
    });
    await act(async () => saved.resolve(() => (releases += 1)));
    expect(switches).toEqual([]);
    expect(result.current.activeAccountId).toBe("acc-a");
    expect(releases).toBe(1);
  });

  it("switches once when an account is picked again after going back", async () => {
    const saved = Promise.withResolvers<() => void>();
    let releases = 0;
    const { result, switches, switchesNotMade } = await renderController(() => saved.promise);
    await act(async () => {
      void result.current.switchAccount("acc-b");
      void result.current.switchAccount("acc-a");
      void result.current.switchAccount("acc-b");
    });
    await act(async () => saved.resolve(() => (releases += 1)));
    expect(switches).toEqual(["acc-b"]);
    expect(result.current.activeAccountId).toBe("acc-b");
    expect(releases).toBe(2);
    expect(switchesNotMade()).toBe(0);
  });

  it.each(["acc-c", "acc-a"])(
    "ends up in %s when it is picked while the server is asked for another account",
    async (pickedLast) => {
      const answered = Promise.withResolvers<undefined>();
      const controller = await renderController(
        async () => ignore,
        (accountId) => (accountId === "acc-b" ? answered.promise : undefined)
      );
      const { result, switches, foreignRequests } = controller;
      await act(async () => void result.current.switchAccount("acc-b"));
      await act(async () => void result.current.switchAccount(pickedLast));
      expect(switches).toEqual([]);

      await act(async () => answered.resolve(undefined));
      expect(switches).toEqual(["acc-b", pickedLast]);
      expect(result.current.activeAccountId).toBe(pickedLast);
      expect(controller.sessionAccountId()).toBe(pickedLast);
      expect(foreignRequests).toEqual([]);
    }
  );

  it("stays without another request when the server refuses a switch the user went back from", async () => {
    const answered = Promise.withResolvers<Response>();
    const asked: string[] = [];
    const { result } = await renderController(
      async () => ignore,
      (accountId) => {
        asked.push(accountId);
        return answered.promise;
      }
    );
    await act(async () => void result.current.switchAccount("acc-b"));
    await act(async () => void result.current.switchAccount("acc-a"));
    await act(async () => answered.resolve(new Response("{}", { status: 503 })));
    expect(asked).toEqual(["acc-b"]);
    expect(result.current.activeAccountId).toBe("acc-a");
  });

  it("makes the requested switch when its account is picked once more", async () => {
    const answered = Promise.withResolvers<undefined>();
    const { result, switches } = await renderController(
      async () => ignore,
      () => answered.promise
    );
    await act(async () => void result.current.switchAccount("acc-b"));
    await act(async () => void result.current.switchAccount("acc-c"));
    await act(async () => void result.current.switchAccount("acc-b"));
    await act(async () => answered.resolve(undefined));
    expect(switches).toEqual(["acc-b"]);
    expect(result.current.activeAccountId).toBe("acc-b");
  });

  it("reports a switch the server refused or did not answer", async () => {
    const refused = await renderController(
      async () => ignore,
      () => new Response("{}", { status: 503 })
    );
    await act(async () => void (await refused.result.current.switchAccount("acc-b")));
    expect(refused.switchesNotMade()).toBe(1);

    const unanswered = await renderController(
      async () => ignore,
      () => Promise.reject(new TypeError("Failed to fetch"))
    );
    await act(async () => void (await unanswered.result.current.switchAccount("acc-b")));
    expect(unanswered.switchesNotMade()).toBe(1);
  });

  it("does not give up a switch that only waits for the user to sign in again", async () => {
    const { result, switchesNotMade } = await renderController(
      async () => ignore,
      () => new Response("{}", { status: 401 })
    );
    await act(async () => void (await result.current.switchAccount("acc-b")));
    expect(switchesNotMade()).toBe(0);
  });

  it("leaves a deleted account without saving to it", async () => {
    let asked = 0;
    const { result, switches } = await renderController(async () => {
      asked += 1;
      return null;
    });
    await act(() => result.current.deleteAccount("acc-a"));
    expect(asked).toBe(0);
    expect(switches).toEqual(["acc-b"]);
    expect(result.current.activeAccountId).toBe("acc-b");
  });

  it("keeps the folders on screen when a new account is added but not switched to", async () => {
    const { result, folderRefreshes } = await renderController(async () => null);
    await act(() => result.current.saveAccount(account("acc-unsaved")));
    expect(result.current.activeAccountId).toBe("acc-a");
    expect(folderRefreshes).toEqual([]);
  });
});
