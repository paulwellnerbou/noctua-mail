// Runs only under `bun run test:dom`, which preloads lib/testSetupDom.ts.
import { afterEach, describe, expect, it } from "bun:test";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useState } from "react";
import type { Folder } from "@/lib/data";
import { useRefreshFolders } from "./useRefreshFolders";

afterEach(cleanup);

const inboxOf = (accountId: string): Folder => ({
  id: `${accountId}:INBOX`,
  accountId,
  name: "INBOX",
  count: 0
});

const readErrorMessage = async () => "Forbidden";

function renderFolders() {
  const answers: Array<(response: Response) => void> = [];
  const errors: string[] = [];
  const apiFetch = () => new Promise<Response>((resolve) => answers.push(resolve));
  const reportError = (message: string) => void errors.push(message);
  const { result, rerender } = renderHook(
    ({ activeAccountId }) => {
      const [folders, setFolders] = useState<Folder[]>([]);
      const refreshFolders = useRefreshFolders({
        activeAccountId,
        apiFetch,
        readErrorMessage,
        reportError,
        setFolders
      });
      return { folders, refreshFolders };
    },
    { initialProps: { activeAccountId: "acc-a" } }
  );
  const switchTo = (activeAccountId: string) => rerender({ activeAccountId });
  return { result, answers, errors, switchTo };
}

describe("useRefreshFolders", () => {
  it("shows the folders of the active account", async () => {
    const { result, answers } = renderFolders();
    await act(async () => {
      const refresh = result.current.refreshFolders();
      answers[0](Response.json([inboxOf("acc-a")]));
      await refresh;
    });
    expect(result.current.folders).toEqual([inboxOf("acc-a")]);
  });

  it("keeps the folders on screen when the answer for a former account arrives late", async () => {
    const { result, answers, switchTo } = renderFolders();
    const late = result.current.refreshFolders();
    switchTo("acc-b");
    await act(async () => {
      const refresh = result.current.refreshFolders();
      answers[1](Response.json([inboxOf("acc-b")]));
      await refresh;
    });

    await act(async () => {
      answers[0](Response.json([inboxOf("acc-a")]));
      expect(await late).toEqual([inboxOf("acc-a")]);
    });

    expect(result.current.folders).toEqual([inboxOf("acc-b")]);
  });

  it("reports a failure only for the account on screen", async () => {
    const { result, answers, errors, switchTo } = renderFolders();
    const late = result.current.refreshFolders();
    switchTo("acc-b");
    const current = result.current.refreshFolders();

    await act(async () => {
      answers[0](new Response(null, { status: 403 }));
      await late;
    });
    expect(errors).toEqual([]);

    await act(async () => {
      answers[1](new Response(null, { status: 403 }));
      await current;
    });
    expect(errors).toEqual(["Forbidden"]);
  });
});
