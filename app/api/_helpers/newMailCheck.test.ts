import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Account, Folder } from "@/lib/data";
import type { NewSyncFolderDecision } from "@/lib/mail/imap";
import { installFakeSyncWorkers } from "@/lib/testSyncWorkers";
import { runNewMailCheck } from "./newMailCheck";

let workers: ReturnType<typeof installFakeSyncWorkers>;
let accountSeq = 0;

beforeEach(() => {
  workers = installFakeSyncWorkers();
});

afterEach(() => workers.drainAndRestore());

function startCheck(
  counts: { newMail: number; olderMail: number; both?: number },
  timeoutMs = 10_000
) {
  accountSeq += 1;
  const accountId = `acc-new-mail-check-${accountSeq}`;
  const connection = {
    host: "mail.example.test",
    port: 993,
    secure: true,
    user: "owner@example.test",
    password: "synthetic"
  };
  const account: Account = {
    id: accountId,
    name: "New Mail Check Test",
    email: "owner@example.test",
    avatar: "",
    imap: connection,
    smtp: connection
  };
  const decide = (
    name: string,
    { hasNewMail, missesOlderMail }: { hasNewMail: boolean; missesOlderMail: boolean }
  ): NewSyncFolderDecision => ({
    folderId: `${accountId}:${name}`,
    mailboxPath: name,
    uidNext: 10,
    skip: !hasNewMail,
    missesOlderMail,
    reason: hasNewMail ? "has-new-uids" : "no-new-uids"
  });
  const decisions = [
    ...Array.from({ length: counts.olderMail }, (_, i) =>
      decide(`Older${i}`, { hasNewMail: false, missesOlderMail: true })
    ),
    ...Array.from({ length: counts.newMail }, (_, i) =>
      decide(`New${i}`, { hasNewMail: true, missesOlderMail: false })
    ),
    ...Array.from({ length: counts.both ?? 0 }, (_, i) =>
      decide(`Both${i}`, { hasNewMail: true, missesOlderMail: true })
    )
  ];
  return runNewMailCheck(account, accountId, undefined, {
    getFolders: async () =>
      decisions.map(
        ({ folderId, mailboxPath }): Folder => ({
          id: folderId,
          accountId,
          name: mailboxPath,
          count: 0
        })
      ),
    planNewSyncFolders: async () => decisions,
    pollIntervalMs: 1,
    timeoutMs
  });
}

/** Exits the given number of workers as soon as the check has started them. */
async function finishWorkers(count: number) {
  for (let i = 0; i < count; i += 1) {
    while (!workers.spawned[i]) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await workers.finishNext();
  }
}

/** Exits workers until the queue is empty, and returns the jobs that ran. */
async function finishAllWorkers() {
  while (workers.spawned.some((worker) => !worker.exited)) await workers.finishNext();
  return workers.spawned.map(({ payload }) => ({ folderId: payload.folderId, mode: payload.mode }));
}

describe("runNewMailCheck", () => {
  test("loads older mail after the new mail, without waiting for it", async () => {
    const check = startCheck({ newMail: 2, olderMail: 1 });
    await finishWorkers(2);

    const result = await check;

    expect(result).toMatchObject({ foldersWithNewMail: 2, foldersLoadingOlderMail: 1 });
    expect(result.jobs.map((job) => job.status)).toEqual(["done", "done"]);
    expect(workers.spawned.map(({ payload }) => payload.mode)).toEqual(["new", "new", "repair"]);
    expect(workers.spawned[2].exited).toBe(false);
  });

  test("waits for the new mail of a folder that also misses older mail", async () => {
    const check = startCheck({ newMail: 0, olderMail: 0, both: 1 });
    await finishWorkers(1);

    const result = await check;

    expect(result).toMatchObject({ foldersWithNewMail: 1, foldersLoadingOlderMail: 1 });
    expect(result.jobs.map((job) => job.status)).toEqual(["done"]);
    expect(workers.spawned.map(({ payload }) => payload.mode)).toEqual(["new", "repair"]);
  });

  test("every job keeps its folder when many folders have new mail", async () => {
    const check = startCheck({ newMail: 60, olderMail: 20 });
    await finishWorkers(60);

    expect((await check).foldersLoadingOlderMail).toBe(20);

    const jobs = await finishAllWorkers();
    expect(jobs.filter((job) => job.mode === "repair" && job.folderId)).toHaveLength(20);
    expect(jobs).toHaveLength(80);
  });

  test("starts only as much older mail as the queue has room for", async () => {
    const result = await startCheck({ newMail: 60, olderMail: 20 }, 1);
    expect(result.timedOut).toBe(true);

    const jobs = await finishAllWorkers();
    const olderMailJobs = jobs.filter((job) => job.mode === "repair" && job.folderId);
    expect(olderMailJobs).toHaveLength(result.foldersLoadingOlderMail);
    expect(olderMailJobs.length).toBeGreaterThan(0);
    expect(jobs.filter((job) => job.mode === "new" && job.folderId)).toHaveLength(60);
    expect(jobs.filter((job) => !job.folderId)).toEqual([]);
  });
});
