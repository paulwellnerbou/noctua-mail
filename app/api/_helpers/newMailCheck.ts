import type { Account } from "@/lib/data";
import { getFolders } from "@/lib/serverDb";
import { planImapNewSyncFolders, type NewSyncFolderDecision } from "@/lib/mail/imap";
import { countFreeSyncQueueSlots, getSyncJob, startSyncJob, type SyncJob } from "@/lib/syncJobs";

// The next check picks up the remaining folders.
const MAX_OLDER_MAIL_JOBS = 20;

export type NewMailCheckResult = {
  ok: boolean;
  foldersChecked: number;
  foldersWithNewMail: number;
  /** Folders whose older mail is being loaded in the background; not waited for. */
  foldersLoadingOlderMail: number;
  jobIds: string[];
  timedOut?: true;
  jobs: Pick<SyncJob, "id" | "status" | "result" | "error">[];
};

type NewMailCheckDeps = {
  getFolders: typeof getFolders;
  planNewSyncFolders: typeof planImapNewSyncFolders;
  pollIntervalMs: number;
  timeoutMs: number;
};

const defaultDeps: NewMailCheckDeps = {
  getFolders,
  planNewSyncFolders: planImapNewSyncFolders,
  pollIntervalMs: 1_000,
  timeoutMs: 120_000
};

export async function runNewMailCheck(
  account: Account,
  accountId: string,
  clientId?: string,
  depsOverride: Partial<NewMailCheckDeps> = {}
): Promise<NewMailCheckResult> {
  const deps = { ...defaultDeps, ...depsOverride };
  const folders = await deps.getFolders(accountId);
  const folderIds = folders.filter((f) => f.accountId === accountId).map((f) => f.id);

  if (folderIds.length === 0) {
    return {
      ok: true,
      foldersChecked: 0,
      foldersWithNewMail: 0,
      foldersLoadingOlderMail: 0,
      jobIds: [],
      jobs: []
    };
  }

  const decisions = await deps.planNewSyncFolders(account, folderIds, clientId);
  const startJob = (d: NewSyncFolderDecision, mode: "new" | "repair") =>
    startSyncJob({ accountId, folderId: d.folderId, mode }, clientId);
  const foldersToSync = decisions.filter((d) => !d.skip);
  const jobIds = foldersToSync.map((d) => startJob(d, "new").id);

  const deadline = Date.now() + deps.timeoutMs;
  const pending = new Set(jobIds);

  while (pending.size > 0 && Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, deps.pollIntervalMs));
    for (const jobId of [...pending]) {
      const job = getSyncJob(jobId);
      if (!job || job.status === "done" || job.status === "failed") {
        pending.delete(jobId);
      }
    }
  }

  const timedOut = pending.size > 0;

  // Jobs beyond the queue limit would lose their folder.
  const olderMailJobs = decisions
    .filter((d) => d.missesOlderMail)
    .slice(0, Math.min(MAX_OLDER_MAIL_JOBS, countFreeSyncQueueSlots(accountId)))
    .map((d) => startJob(d, "repair"));

  const completedJobs = jobIds.flatMap((jobId) => {
    const job = getSyncJob(jobId);
    if (!job) return [];
    return [{ id: job.id, status: job.status, result: job.result, error: job.error }];
  });

  return {
    ok: true,
    foldersChecked: decisions.length,
    foldersWithNewMail: foldersToSync.length,
    foldersLoadingOlderMail: olderMailJobs.length,
    jobIds,
    ...(timedOut ? { timedOut: true as const } : {}),
    jobs: completedJobs
  };
}
