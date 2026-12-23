import type { Topic } from "@/lib/data";
import { folderPathLabel } from "@/lib/mailboxPaths";
import { getFolders, listThreadMessages } from "@/lib/serverDb";
import { isDraftsFolder } from "@/lib/specialFolders";
import { getTopicsForThreads, listTopics } from "@/lib/topics";
import {
  changedProperty,
  getUndo,
  isTopicChange,
  toTopicLabel,
  type MailChange,
  type MailChangeAction,
  type ProposeChangesOutput
} from "./changes";

const MAX_PROPOSED_CHANGES = 200;

export type ChangeRequest = {
  accountId: string;
  ids: string[];
  action: MailChangeAction;
  /** A folder id or a topic name. */
  target?: string;
};

function findTopic(topics: Topic[], name = "") {
  const wanted = name.trim().toLowerCase();
  const topic = topics.find((entry) => entry.name.toLowerCase() === wanted);
  if (!topic) throw new Error(`Unknown topic "${name}". Use a name from list_topics.`);
  return topic;
}

async function prepareForAccount(
  accountId: string,
  requests: ChangeRequest[]
): Promise<ProposeChangesOutput> {
  const [folders, topics, { items: mails }] = await Promise.all([
    getFolders(accountId),
    listTopics(accountId),
    listThreadMessages({
      accountId,
      threadIds: [],
      messageIds: requests.flatMap((request) => request.ids)
    })
  ]);
  const mailsById = new Map(mails.map((mail) => [mail.id, mail]));
  const foldersById = new Map(folders.map((folder) => [folder.id, folder]));
  // With its parents, because folders in different places can share a name.
  const describeFolder = (id: string) => {
    const folder = foldersById.get(id);
    return folder ? folderPathLabel(folder, foldersById) : id;
  };
  const topicsByThreadId = await getTopicsForThreads(accountId, [
    ...new Set(mails.map((mail) => mail.threadId))
  ]);

  const resolveTarget = ({ action, target }: ChangeRequest) => {
    if (isTopicChange({ action })) {
      const topic = toTopicLabel(findTopic(topics, target));
      return { id: topic.id, name: topic.name, topic };
    }
    if (action !== "move") return undefined;
    const folder = foldersById.get(target ?? "");
    if (!folder) throw new Error(`Unknown folder id "${target ?? ""}". Use an id from list_folders.`);
    if (isDraftsFolder(folder.id, folders)) throw new Error("Mail cannot be moved to the drafts.");
    return { id: folder.id, name: describeFolder(folder.id), topic: undefined };
  };

  const output: ProposeChangesOutput = { changes: [], unchanged: 0 };
  const actionByProperty = new Map<string, string>();
  for (const request of requests) {
    const target = resolveTarget(request);
    for (const mailId of request.ids) {
      const mail = mailsById.get(mailId);
      if (!mail) throw new Error(`Unknown mail id "${mailId}" in account ${accountId}.`);
      const change: MailChange = {
        accountId,
        mailId,
        action: request.action,
        target: target?.id
      };

      const owner = isTopicChange(change) ? mail.threadId : mail.id;
      const property = `${owner} ${changedProperty(change)}`;
      const wanted = `${change.action} ${change.target}`;
      const earlier = actionByProperty.get(property);
      if (earlier === wanted) continue;
      if (earlier) throw new Error(`Contradicting changes for the mail "${mailId}".`);
      actionByProperty.set(property, wanted);

      const mailTopics = topicsByThreadId.get(mail.threadId) ?? [];
      const isNeeded = getUndo(change, {
        folderId: mail.folderId,
        flags: mail.flags ?? [],
        topicIds: mailTopics.map((topic) => topic.id)
      });
      if (!isNeeded) {
        output.unchanged += 1;
        continue;
      }
      output.changes.push({
        change,
        mail: {
          messageId: mail.messageId,
          subject: mail.subject,
          from: mail.from,
          folder: describeFolder(mail.folderId),
          topics: mailTopics.map(toTopicLabel)
        },
        targetName: target?.name,
        targetTopic: target?.topic
      });
    }
  }
  return output;
}

/**
 * Turns what the model asks for into changes the user can judge: every id is
 * checked, and what would change nothing is left out.
 */
export async function prepareProposal(requests: ChangeRequest[]): Promise<ProposeChangesOutput> {
  if (requests.reduce((sum, request) => sum + request.ids.length, 0) > MAX_PROPOSED_CHANGES) {
    throw new Error(`Propose at most ${MAX_PROPOSED_CHANGES} changes at once.`);
  }
  const prepared = await Promise.all(
    [...new Set(requests.map((request) => request.accountId))].map((accountId) =>
      prepareForAccount(
        accountId,
        requests.filter((request) => request.accountId === accountId)
      )
    )
  );
  return {
    changes: prepared.flatMap((entry) => entry.changes),
    unchanged: prepared.reduce((sum, entry) => sum + entry.unchanged, 0)
  };
}

/** What the model learns about a card, now and in later turns. */
export function describeProposal({ changes, unchanged }: ProposeChangesOutput) {
  return {
    type: "json" as const,
    value: {
      changes: changes.map(({ change, targetName, status = "proposed", error }) => ({
        id: change.mailId,
        accountId: change.accountId,
        action: change.action,
        ...(targetName ? { target: targetName } : {}),
        status,
        ...(error ? { error } : {})
      })),
      alreadyThatWay: unchanged
    }
  };
}
