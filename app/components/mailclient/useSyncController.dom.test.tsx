// Runs only under `bun run test:dom`, which preloads lib/testSetupDom.ts.
import { afterEach, describe, expect, it } from "bun:test";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { Folder } from "@/lib/data";
import type { SyncMode } from "@/lib/syncPolicy";
import type { NewSyncFolderDecision } from "./syncJobTypes";
import type { SyncJobResult } from "./types";
import { useSyncController, type UseSyncControllerParams } from "./useSyncController";

afterEach(cleanup);

const ACCOUNT_ID = "acc-a";

const folder = (name: string): Folder => ({
  id: `${ACCOUNT_ID}:${name}`,
  accountId: ACCOUNT_ID,
  name,
  count: 0
});

const ignore = () => {};

/** What these tests do not look at. `authState` keeps the stream and the poll loop off. */
const otherParams = {
  activeVirtualFolderId: "",
  searchScope: "folder",
  authState: "loading",
  inboxMailboxPath: "INBOX",
  otherAccounts: [],
  readErrorMessage: async () => "Forbidden",
  pushNotice: ignore,
  showNotification: async () => true,
  refreshPendingCalendarReminders: async () => {},
  setFolders: ignore,
  setMessages: ignore,
  setActiveFolderId: ignore,
  isNotificationSuppressedFolder: () => false,
  updateMessagesWithCurrentResultPrune: ignore,
  confirmFullSyncStart: async () => true
} satisfies Partial<UseSyncControllerParams>;

type Job = {
  id: string;
  folderId: string;
  mode: SyncMode;
  finish: (result: SyncJobResult) => void;
  /** The server refuses the status, as it does after a switch to another account. */
  refuse: () => void;
};

function renderSync(params: {
  folders: Folder[];
  serverFolders?: Folder[];
  hasNewMail?: string[];
  missesOlderMail?: string[];
  /** Answers the plan for new mail in place of the server. */
  planResponse?: Promise<Response>;
  confirmFullSyncStart?: UseSyncControllerParams["confirmFullSyncStart"];
}) {
  const { folders, serverFolders = folders, hasNewMail = [], missesOlderMail = [] } = params;
  const jobs: Job[] = [];
  const statuses = new Map<string, Promise<Response>>();
  const errors: string[] = [];
  let listRefreshes = 0;

  const addJob = (id: string, folderId: string, mode: SyncMode) => {
    const { promise, resolve } = Promise.withResolvers<Response>();
    statuses.set(id, promise);
    jobs.push({
      id,
      folderId,
      mode,
      finish: (result) => resolve(Response.json({ ok: true, job: { status: "done", result } })),
      refuse: () => resolve(new Response(null, { status: 403 }))
    });
  };

  const apiFetch: UseSyncControllerParams["apiFetch"] = async (input, init) => {
    const url = new URL(String(input), "http://localhost");
    const jobId = url.searchParams.get("jobId");
    if (jobId) return (await statuses.get(jobId)!).clone();
    const body = JSON.parse(String(init?.body));
    if (url.pathname.endsWith("/sync/new-candidates")) {
      if (params.planResponse) return params.planResponse;
      const decisions = (body.folderIds as string[]).map(
        (folderId): NewSyncFolderDecision => ({
          folderId,
          mailboxPath: folderId,
          uidNext: 10,
          skip: !hasNewMail.includes(folderId),
          missesOlderMail: missesOlderMail.includes(folderId),
          reason: hasNewMail.includes(folderId) ? "has-new-uids" : "no-new-uids"
        })
      );
      return Response.json({ ok: true, decisions });
    }
    const id = `job-${jobs.length + 1}`;
    addJob(id, body.folderId, body.mode);
    return Response.json({ ok: true, jobId: id });
  };
  const refreshMailboxData = async () => {
    listRefreshes += 1;
    return true;
  };
  const refreshFolders = async () => serverFolders;
  const reportError = (message: string) => void errors.push(message);
  const currentKeyRef = { current: "list" };

  const { result, rerender } = renderHook(
    ({ activeAccountId }) =>
      useSyncController({
        ...otherParams,
        confirmFullSyncStart: params.confirmFullSyncStart ?? otherParams.confirmFullSyncStart,
        activeAccountId,
        activeFolderId: folders[0].id,
        accountFolders: folders,
        inboxFolder: folders[0],
        apiFetch,
        reportError,
        refreshMailboxData,
        refreshFolders,
        currentKeyRef
      }),
    { initialProps: { activeAccountId: ACCOUNT_ID } }
  );

  return {
    result,
    jobs,
    errors,
    addJob,
    listRefreshes: () => listRefreshes,
    switchAccount: () => rerender({ activeAccountId: "acc-b" }),
    waitForJobs: (count: number) => waitFor(() => expect(jobs).toHaveLength(count))
  };
}

describe("loading older mail", () => {
  it("refreshes the list after the first part and once after the last one", async () => {
    const inbox = folder("INBOX");
    const { result, jobs, addJob, listRefreshes, waitForJobs } = renderSync({ folders: [inbox] });

    let sync: Promise<void> = Promise.resolve();
    act(() => {
      sync = result.current.syncAccount(inbox.id, "repair");
    });
    await waitForJobs(1);
    addJob("part-2", inbox.id, "repair");
    addJob("part-3", inbox.id, "repair");
    addJob("part-4", inbox.id, "repair");
    await act(async () => {
      jobs[0].finish({ count: 500, nextJobId: "part-2" });
      jobs[1].finish({ count: 500, nextJobId: "part-3" });
      jobs[2].finish({ count: 500, nextJobId: "part-4" });
      jobs[3].finish({ count: 20 });
      await sync;
    });

    expect(listRefreshes()).toBe(2);
  });

  it("does not keep the account syncing while a new folder is loaded", async () => {
    const inbox = folder("INBOX");
    const added = folder("Added");
    const { result, jobs, waitForJobs } = renderSync({
      folders: [inbox],
      serverFolders: [inbox, added]
    });

    await act(async () => result.current.syncAccount(undefined, "new"));
    await waitForJobs(1);

    expect(jobs[0]).toMatchObject({ folderId: added.id, mode: "repair" });
    expect(result.current.isSyncing).toBe(false);
    await act(async () => jobs[0].finish({ count: 3 }));
  });

  it("stops quietly when another account is opened", async () => {
    const folders = [folder("INBOX"), folder("One"), folder("Two")];
    const { result, jobs, errors, switchAccount, waitForJobs } = renderSync({
      folders,
      missesOlderMail: [folders[1].id, folders[2].id]
    });
    await act(async () => result.current.syncAccount(undefined, "new"));
    await waitForJobs(1);

    switchAccount();
    await act(async () => {
      jobs[0].refuse();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(jobs).toHaveLength(1);
    expect(errors).toEqual([]);
  });
});

describe("opening another account during a sync", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it("leaves the syncing state to the sync of the opened account", async () => {
    const folders = [folder("INBOX"), folder("One")];
    const { result, jobs, errors, switchAccount, waitForJobs } = renderSync({
      folders,
      hasNewMail: folders.map(({ id }) => id)
    });
    await act(async () => result.current.syncAccount(undefined, "new"));
    await waitForJobs(1);
    switchAccount();
    await act(async () => result.current.syncAccount(undefined, "new"));
    await waitForJobs(2);

    await act(async () => {
      jobs[0].refuse();
      await settle();
    });

    expect(jobs).toHaveLength(2);
    expect(result.current.isSyncing).toBe(true);
    expect(errors).toEqual([]);
  });

  it("stops a full sync and ends its syncing state", async () => {
    const { result, jobs, errors, switchAccount, waitForJobs } = renderSync({
      folders: [folder("INBOX"), folder("One")]
    });
    await act(async () => result.current.syncAccount(undefined, "full"));
    await waitForJobs(1);
    switchAccount();

    await act(async () => {
      jobs[0].refuse();
      await settle();
    });

    expect(jobs).toHaveLength(1);
    expect(result.current.isSyncing).toBe(false);
    expect(errors).toEqual([]);
  });

  it.each(["confirmed", "failed"])(
    "leaves the opened account alone when the full sync is %s after the switch",
    async (outcome) => {
      const inbox = folder("INBOX");
      const confirmation = Promise.withResolvers<boolean>();
      const { result, jobs, errors, switchAccount, waitForJobs } = renderSync({
        folders: [inbox],
        hasNewMail: [inbox.id],
        confirmFullSyncStart: () => confirmation.promise
      });
      act(() => void result.current.syncAccount(undefined, "full"));
      switchAccount();
      await act(async () => result.current.syncAccount(undefined, "new"));
      await waitForJobs(1);

      await act(async () => {
        if (outcome === "confirmed") confirmation.resolve(true);
        else confirmation.reject(new Error("Synthetic failure"));
        await settle();
      });

      expect(jobs).toHaveLength(1);
      expect(result.current.isSyncing).toBe(true);
      expect(errors).toEqual([]);
    }
  );

  it("does not report that the plan for new mail was refused", async () => {
    const plan = Promise.withResolvers<Response>();
    const { result, jobs, errors, switchAccount } = renderSync({
      folders: [folder("INBOX")],
      planResponse: plan.promise
    });
    await act(async () => result.current.syncAccount(undefined, "new"));
    switchAccount();

    await act(async () => {
      plan.resolve(new Response(null, { status: 403 }));
      await settle();
    });

    expect(jobs).toEqual([]);
    expect(result.current.isSyncing).toBe(false);
    expect(errors).toEqual([]);
  });
});
