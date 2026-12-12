import { decidePostSendSentSync } from "@/lib/syncPolicy";
import { logSyncPolicyCall } from "@/lib/syncPolicyLogging";
import type { NoticeInput } from "../types";
import type { SyncFolderWithBackground } from "./composeTypes";

/** What is left to do for a mail once the server has sent it. */
export type SentMail = {
  subject: string;
  sentFolderId: string | null;
  sentMessageUid: number | null;
  inviteWarning: string | null;
};

/** Brings the sent mail into the local Sent folder. */
export async function syncSentMail(
  accountId: string,
  { sentFolderId, sentMessageUid }: SentMail,
  syncFolder: SyncFolderWithBackground
) {
  const decision = decidePostSendSentSync({ sentFolderId });
  const triggerId = logSyncPolicyCall({
    caller: "post-send-sent-refresh",
    policy: "decidePostSendSentSync",
    accountId,
    folderId: sentFolderId,
    input: { sentFolderId },
    decision
  });
  if (decision.kind !== "folder") return;
  await syncFolder(
    decision.folderId,
    false,
    sentMessageUid !== null ? "new" : decision.mode,
    {
      backfillUids: sentMessageUid !== null ? [sentMessageUid] : undefined,
      fullSyncReason: decision.reason,
      triggerId
    }
  );
}

export function getSentMailNotices({ subject, inviteWarning }: SentMail): NoticeInput[] {
  const notices: NoticeInput[] = [
    {
      type: "success",
      title: "Email sent.",
      description: subject.trim() ? subject.trim().slice(0, 180) : undefined
    }
  ];
  if (inviteWarning) {
    notices.push({
      type: "warning",
      title: "Invitation email sent",
      description: inviteWarning
    });
  }
  return notices;
}
