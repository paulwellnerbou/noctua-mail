// Runs only under `bun run test:dom`, which preloads lib/testSetupDom.ts.
import { afterEach, describe, expect, it } from "bun:test";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  DETACHED_COMPOSE_EVENT_STORAGE_KEY,
  type DetachedComposeEvent
} from "@/lib/ui/detachedComposeHandoff";
import type { NoticeInput } from "./types";
import { useDetachedComposeEvents } from "./useDetachedComposeEvents";

afterEach(cleanup);

const sentEvent: DetachedComposeEvent = {
  version: 1,
  eventId: "event-1",
  handoffId: "handoff-1",
  accountId: "acc-a",
  outcome: "sent",
  draftId: null,
  sourceMessageId: "source-1",
  mode: "reply",
  createdAtMs: 1,
  notices: [{ type: "success", title: "Email sent." }],
  syncJobId: "job-1"
};

function renderMainWindow(activeAccountId: string) {
  const notices: NoticeInput[] = [];
  /** The account on screen at each reconcile. */
  const reconciled: string[] = [];
  const awaitedJobs: string[][] = [];
  const job = Promise.withResolvers<void>();
  const { rerender } = renderHook(
    ({ accountId }) =>
      useDetachedComposeEvents({
        activeAccountId: accountId,
        pushNotice: (notice) => notices.push(notice),
        reconcile: () => reconciled.push(accountId),
        waitForSyncJob: (...args) => {
          awaitedJobs.push(args);
          return job.promise;
        }
      }),
    { initialProps: { accountId: activeAccountId } }
  );
  const receive = (event: DetachedComposeEvent) =>
    act(async () => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: DETACHED_COMPOSE_EVENT_STORAGE_KEY,
          newValue: JSON.stringify(event)
        })
      );
    });
  return {
    notices,
    reconciled,
    awaitedJobs,
    receive,
    show: (accountId: string) => rerender({ accountId }),
    finishSync: () => act(async () => job.resolve()),
    failSync: () => act(async () => job.reject(new Error("Sync job failed.")))
  };
}

describe("a mail sent from a composer window", () => {
  it("is reported at once, and the view is brought up to date again once it is in Sent", async () => {
    const main = renderMainWindow("acc-a");
    await main.receive(sentEvent);
    expect(main.notices).toEqual([{ type: "success", title: "Email sent." }]);
    expect(main.awaitedJobs).toEqual([["acc-a", "job-1"]]);
    expect(main.reconciled).toEqual(["acc-a"]);

    await main.finishSync();
    expect(main.reconciled).toEqual(["acc-a", "acc-a"]);
  });

  it("leaves the account alone that is switched to while the mail is synced", async () => {
    const main = renderMainWindow("acc-a");
    await main.receive(sentEvent);
    main.show("acc-b");
    await main.finishSync();
    expect(main.reconciled).toEqual(["acc-a"]);
  });

  it("is only reported while another account is shown", async () => {
    const main = renderMainWindow("acc-b");
    await main.receive(sentEvent);
    expect(main.notices).toHaveLength(1);
    expect(main.awaitedJobs).toEqual([]);
    expect(main.reconciled).toEqual([]);
  });

  it("still brings the view up to date when the sync fails", async () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      const main = renderMainWindow("acc-a");
      await main.receive(sentEvent);
      await main.failSync();
      expect(main.reconciled).toEqual(["acc-a", "acc-a"]);
      expect(main.notices).toHaveLength(1);
    } finally {
      console.warn = warn;
    }
  });
});
