import type { Folder } from "@/lib/data";
import { stageMessageMoves } from "@/lib/db";
import { folderMailboxPath } from "@/lib/mailboxPaths";
import { enqueueMessageMoveJobs } from "@/lib/messageMoveJobs";

/**
 * Moves mails to another folder of their account. The local copy changes at
 * once; the mail server follows in a background job that puts a mail back when
 * the server refuses. Mails that cannot be moved are missing from the result.
 */
export async function startMessageMoves({
  accountId,
  messageIds,
  destinationFolder,
  clientId
}: {
  accountId: string;
  messageIds: string[];
  destinationFolder: Folder;
  clientId?: string;
}) {
  const staged = await stageMessageMoves({
    accountId,
    messageIds,
    destinationFolderId: destinationFolder.id,
    destinationMailboxPath: folderMailboxPath(destinationFolder, accountId)
  });
  enqueueMessageMoveJobs(staged.map((item) => ({ ...item, accountId, clientId })));
  return staged;
}
