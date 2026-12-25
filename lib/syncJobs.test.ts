import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getSyncJob, startSyncJob } from "./syncJobs";
import { installFakeSyncWorkers } from "./testSyncWorkers";

let workers: ReturnType<typeof installFakeSyncWorkers>;
let accountSeq = 0;

// The job registry is module-level and survives across tests, so every test
// needs an account of its own — `bun test --rerun-each` replays the same file.
const nextAccountId = (label: string) => {
  accountSeq += 1;
  return `acc-${label}-${accountSeq}`;
};

beforeEach(() => {
  workers = installFakeSyncWorkers();
});

afterEach(() => workers.drainAndRestore());

describe("sync job queue", () => {
  test("queues folder syncs independently instead of collapsing them", async () => {
    const accountId = nextAccountId("queue-independent");
    const running = startSyncJob({ accountId, folderId: `${accountId}:INBOX`, mode: "new" });
    const queuedArchive = startSyncJob({
      accountId,
      folderId: `${accountId}:Archive`,
      mode: "new"
    });
    const queuedSent = startSyncJob({ accountId, folderId: `${accountId}:Sent`, mode: "new" });

    expect(running.status).toBe("running");
    expect(queuedArchive.status).toBe("queued");
    expect(queuedSent.status).toBe("queued");
    expect(queuedArchive.id).not.toBe(queuedSent.id);
    expect(queuedArchive.payload.folderId).toBe(`${accountId}:Archive`);
    expect(queuedSent.payload.folderId).toBe(`${accountId}:Sent`);

    await workers.finishNext();
    expect(workers.spawned).toHaveLength(2);
    expect(workers.spawned[1].payload.folderId).toBe(`${accountId}:Archive`);

    await workers.finishNext();
    expect(workers.spawned).toHaveLength(3);
    expect(workers.spawned[2].payload.folderId).toBe(`${accountId}:Sent`);
  });

  test("joins the running job only while nothing is queued behind it", () => {
    const accountId = nextAccountId("queue-join");
    const folderId = `${accountId}:INBOX`;
    const running = startSyncJob({ accountId, folderId, mode: "new" });

    expect(startSyncJob({ accountId, folderId, mode: "new" }).id).toBe(running.id);

    startSyncJob({ accountId, folderId: `${accountId}:Sent`, mode: "new" });
    const afterQueueing = startSyncJob({ accountId, folderId, mode: "new" });

    expect(afterQueueing.id).not.toBe(running.id);
    expect(afterQueueing.status).toBe("queued");
    expect(afterQueueing.payload.folderId).toBe(folderId);
  });

  test("returns the existing queued job for a repeated request", () => {
    const accountId = nextAccountId("queue-dedup");
    startSyncJob({ accountId, folderId: `${accountId}:INBOX`, mode: "new" });
    const first = startSyncJob({ accountId, folderId: `${accountId}:Sent`, mode: "new" });
    const second = startSyncJob({ accountId, folderId: `${accountId}:Sent`, mode: "new" });

    expect(second.id).toBe(first.id);
  });

  test("lets a new-mail sync overtake a queued full sweep", async () => {
    const accountId = nextAccountId("queue-priority");
    startSyncJob({ accountId, folderId: `${accountId}:INBOX`, mode: "new" });
    const sweep = startSyncJob({ accountId, folderId: `${accountId}:Archive`, mode: "full" });
    const urgent = startSyncJob({ accountId, folderId: `${accountId}:Sent`, mode: "new" });

    await workers.finishNext();

    expect(workers.spawned[1].payload.folderId).toBe(`${accountId}:Sent`);
    expect(getSyncJob(urgent.id)?.status).toBe("running");
    expect(getSyncJob(sweep.id)?.status).toBe("queued");
  });

  test("lets waiting jobs run between two parts of a repair", async () => {
    const accountId = nextAccountId("queue-parts");
    const archiveId = `${accountId}:Archive`;
    const firstPart = startSyncJob({ accountId, folderId: archiveId, mode: "repair" });
    startSyncJob({ accountId, folderId: `${accountId}:INBOX`, mode: "new" });

    await workers.finishNext({ count: 500, continueAfterUid: 740, olderMailUpToUid: 900 });

    const nextJobId = getSyncJob(firstPart.id)?.result?.nextJobId ?? "";
    expect(getSyncJob(nextJobId)?.status).toBe("queued");
    expect(workers.spawned[1].payload.folderId).toBe(`${accountId}:INBOX`);

    await workers.finishNext();
    expect(workers.spawned[2].payload).toMatchObject({
      folderId: archiveId,
      mode: "repair",
      backfillAfterUid: 740,
      olderMailUpToUid: 900
    });
  });

  test("runs the next part of a repair once when nothing else waits", async () => {
    const accountId = nextAccountId("queue-parts-alone");
    const archiveId = `${accountId}:Archive`;
    const firstPart = startSyncJob({ accountId, folderId: archiveId, mode: "repair" });

    await workers.finishNext({ count: 500, continueAfterUid: 740 });

    expect(workers.spawned).toHaveLength(2);
    expect(workers.spawned[1].payload.backfillAfterUid).toBe(740);
    const nextJobId = getSyncJob(firstPart.id)?.result?.nextJobId ?? "";
    expect(getSyncJob(nextJobId)?.status).toBe("running");

    await workers.finishNext({ count: 20 });
    expect(getSyncJob(nextJobId)?.status).toBe("done");
    expect(workers.spawned).toHaveLength(2);
  });

  test("hands the slot to the queue when the running worker died", () => {
    const accountId = nextAccountId("queue-dead-worker");
    const running = startSyncJob({ accountId, folderId: `${accountId}:INBOX`, mode: "new" });
    const queued = startSyncJob({ accountId, folderId: `${accountId}:Sent`, mode: "new" });
    expect(queued.status).toBe("queued");

    // Worker vanished without the monitor noticing — no pid this high can exist.
    running.pid = 2 ** 30;
    const follow = startSyncJob({ accountId, folderId: `${accountId}:Archive`, mode: "new" });

    expect(getSyncJob(running.id)?.status).toBe("failed");
    expect(getSyncJob(queued.id)?.status).toBe("running");
    expect(follow.status).toBe("queued");
  });

  test("carries the latest client id into the promoted job", async () => {
    const accountId = nextAccountId("queue-client");
    startSyncJob({ accountId, folderId: `${accountId}:INBOX`, mode: "new" }, "client-a");
    startSyncJob({ accountId, folderId: `${accountId}:Sent`, mode: "new" }, "client-b");
    startSyncJob({ accountId, folderId: `${accountId}:Sent`, mode: "new" }, "client-c");

    await workers.finishNext();

    expect(workers.spawned[1].payload.clientId).toBe("client-c");
  });
});
