import type { Account } from "@/lib/data";
import { getFolders, getStoredMessagesByIds, type StoredMessageSummary } from "@/lib/db";
import { applyFlagMutationsToMessages, hasValidImapMetadata } from "@/lib/messageFlagMutation";
import { DONE_FLAG, TODO_FLAG, hasMessageFlag } from "@/lib/messageFlags";
import { waitForMessageMoveJobsIdle } from "@/lib/messageMoveJobs";
import { startMessageMoves } from "@/lib/messageMoves";
import { addThreadTopic, getTopicById, getTopicsForThreads, removeThreadTopic } from "@/lib/topics";
import {
  getUndo,
  isTopicChange,
  MAIL_CHANGE_ACTIONS,
  type ApplyChangesResponse,
  type MailChange,
  type MailChangeAction,
  type MailChangeResult,
  type MailState,
  type MailUpdates
} from "./changes";

type FlagStep = { flag?: "seen" | "flagged"; keyword?: string; imapFlag: string; value: boolean };

const seen = (value: boolean): FlagStep => ({ flag: "seen", imapFlag: "\\Seen", value });
const flagged = (value: boolean): FlagStep => ({ flag: "flagged", imapFlag: "\\Flagged", value });
const keyword = (name: string, value: boolean): FlagStep => ({
  keyword: name,
  imapFlag: name,
  value
});

// A new keyword comes first, so that a refused one leaves the mail as it was.
const FLAG_STEPS: Partial<Record<MailChangeAction, FlagStep[]>> = {
  mark_read: [seen(true)],
  mark_unread: [seen(false)],
  flag: [flagged(true)],
  unflag: [flagged(false)],
  mark_todo: [keyword(TODO_FLAG, true), keyword(DONE_FLAG, false)],
  mark_done: [keyword(DONE_FLAG, true), keyword(TODO_FLAG, false)],
  clear_todo: [keyword(TODO_FLAG, false), keyword(DONE_FLAG, false)]
};

const NOT_SYNCED = "This mail is not in sync with the mail server yet. Try again in a moment.";
const REFUSED = "The mail server did not make this change.";

const mailServer = {
  setFlag: applyFlagMutationsToMessages,
  async moveMails(params: Parameters<typeof startMessageMoves>[0]) {
    const started = await startMessageMoves(params);
    await waitForMessageMoveJobsIdle(params.accountId);
    return started;
  }
};

type MailServer = {
  setFlag: typeof mailServer.setFlag;
  moveMails: (
    params: Parameters<typeof startMessageMoves>[0]
  ) => Promise<Array<{ messageId: string }>>;
};

type Context = { account: Account; clientId?: string; server: MailServer };

async function loadMails(accountId: string, mailIds: string[]) {
  const mails = await getStoredMessagesByIds(accountId, mailIds);
  const threadIds = [...new Set(mails.map((mail) => mail.threadId ?? "").filter(Boolean))];
  const topicsByThreadId = await getTopicsForThreads(accountId, threadIds);
  const mailsById = new Map(mails.map((mail) => [mail.id, mail]));
  const stateOf = (mail: StoredMessageSummary): MailState => ({
    folderId: mail.folderId,
    flags: mail.flags,
    topicIds: (topicsByThreadId.get(mail.threadId ?? "") ?? []).map((topic) => topic.id)
  });
  return { mailsById, topicsByThreadId, stateOf };
}

const logFailure = (accountId: string, error: unknown) =>
  console.error("[assistant] applying changes failed", { accountId, error });

const isAsWanted = (flags: string[], step: FlagStep) =>
  hasMessageFlag(flags, step.imapFlag) === step.value;

/** `taken` are the mails that now are as the step wants them, `notSynced` those with an unknown server copy. */
async function takeFlagStep(
  { account, clientId, server }: Context,
  mailIds: string[],
  step: FlagStep
) {
  // Read anew for every step, because a step writes the complete flags of a mail.
  const open = (await getStoredMessagesByIds(account.id, mailIds)).filter(
    ({ flags }) => !isAsWanted(flags, step)
  );
  const targets = open.flatMap(({ id, mailboxPath, imapUid, flags, threadId }) =>
    hasValidImapMetadata({ mailboxPath, imapUid })
      ? [{ messageId: id, mailboxPath: mailboxPath!, imapUid: imapUid!, flags, threadId }]
      : []
  );
  const { imapFlag: _, ...mutation } = step;
  try {
    await server.setFlag({
      accountId: account.id,
      account,
      clientId,
      targets,
      skipRefused: true,
      ...mutation
    });
  } catch (error) {
    logFailure(account.id, error);
  }
  const syncedIds = new Set(targets.map((target) => target.messageId));
  const after = await getStoredMessagesByIds(account.id, mailIds);
  return {
    taken: after.filter(({ flags }) => isAsWanted(flags, step)).map(({ id }) => id),
    notSynced: open.map(({ id }) => id).filter((id) => !syncedIds.has(id))
  };
}

/**
 * Takes back the steps already made on a mail that did not get through all of
 * them. Returns an error for each such mail, also if taking back failed.
 */
async function changeFlags(
  context: Context,
  mailIds: string[],
  steps: FlagStep[]
): Promise<Map<string, string>> {
  const before = await getStoredMessagesByIds(context.account.id, mailIds);
  const notSynced = new Set<string>();
  let complete = mailIds;
  for (const step of steps) {
    const result = await takeFlagStep(context, complete, step);
    result.notSynced.forEach((id) => notSynced.add(id));
    complete = result.taken;
  }

  const completeIds = new Set(complete);
  const incomplete = before.filter(({ id }) => !completeIds.has(id));
  for (const step of [...steps].reverse()) {
    const toRestore = incomplete.filter(({ flags }) => !isAsWanted(flags, step));
    if (toRestore.length === 0) continue;
    await takeFlagStep(
      context,
      toRestore.map(({ id }) => id),
      { ...step, value: !step.value }
    );
  }
  return new Map(incomplete.map(({ id }) => [id, notSynced.has(id) ? NOT_SYNCED : REFUSED]));
}

async function applyToAccount(
  context: Context,
  changes: MailChange[]
): Promise<{ results: MailChangeResult[]; updates: MailUpdates }> {
  const { account, clientId, server } = context;
  const accountId = account.id;
  const mailIds = changes.map((change) => change.mailId);
  const before = await loadMails(accountId, mailIds);
  const errors = new Map<MailChange, string>();
  const undoByChange = new Map<MailChange, MailChange>();

  for (const change of changes) {
    const mail = before.mailsById.get(change.mailId);
    const undo = mail && getUndo(change, before.stateOf(mail));
    if (!mail) errors.set(change, "This mail no longer exists.");
    else if (undo) undoByChange.set(change, undo);
  }
  const open = [...undoByChange.keys()];

  const run = async (affected: MailChange[], work: () => Promise<Map<string, string>>) => {
    try {
      const errorsByMailId = await work();
      for (const change of affected) {
        const error = errorsByMailId.get(change.mailId);
        if (error) errors.set(change, error);
      }
    } catch (error) {
      logFailure(accountId, error);
    }
  };

  for (const change of open.filter(isTopicChange)) {
    const topicId = change.target ?? "";
    const threadId = before.mailsById.get(change.mailId)?.threadId;
    if (!threadId || !(await getTopicById(accountId, topicId))) {
      errors.set(change, "This topic no longer exists.");
      continue;
    }
    const setTopic = change.action === "add_topic" ? addThreadTopic : removeThreadTopic;
    await run([change], async () => {
      await setTopic(accountId, threadId, topicId);
      return new Map();
    });
  }

  // Before the moves: a mail that is on its way has no place where the server
  // could flag it. Undoing passes through here too, so the same holds for it.
  for (const action of MAIL_CHANGE_ACTIONS) {
    const steps = FLAG_STEPS[action];
    const affected = open.filter((change) => change.action === action);
    if (!steps || affected.length === 0) continue;
    await run(affected, () => changeFlags(context, affected.map((change) => change.mailId), steps));
  }

  const moves = open.filter((change) => change.action === "move");
  if (moves.length > 0) {
    const folders = await getFolders(accountId);
    for (const folderId of new Set(moves.map((change) => change.target))) {
      const affected = moves.filter((change) => change.target === folderId);
      const destinationFolder = folders.find((folder) => folder.id === folderId);
      if (!destinationFolder) {
        affected.forEach((change) => errors.set(change, "This folder no longer exists."));
        continue;
      }
      await run(affected, async () => {
        const messageIds = affected.map((change) => change.mailId);
        const started = await server.moveMails({
          accountId,
          messageIds,
          destinationFolder,
          clientId
        });
        const startedIds = new Set(started.map((move) => move.messageId));
        return new Map(
          messageIds.filter((id) => !startedIds.has(id)).map((id) => [id, NOT_SYNCED])
        );
      });
    }
  }

  // What counts is the state afterwards: a batch can fail halfway, and a move
  // that the server refuses is taken back in the background.
  const after = await loadMails(accountId, mailIds);
  const updates: MailUpdates = { accountId, movedIds: [], flagsByMailId: {}, topicsByThreadId: {} };
  const results = changes.map((change): MailChangeResult => {
    const undo = undoByChange.get(change);
    const mail = after.mailsById.get(change.mailId);
    if (!undo && !errors.has(change)) return { status: "unchanged" };
    if (!undo || !mail || errors.has(change) || getUndo(change, after.stateOf(mail))) {
      return { status: "failed", error: errors.get(change) ?? REFUSED };
    }
    if (change.action === "move") {
      updates.movedIds.push(mail.id);
    } else if (isTopicChange(change)) {
      const threadId = mail.threadId ?? "";
      updates.topicsByThreadId[threadId] = after.topicsByThreadId.get(threadId) ?? [];
    } else {
      updates.flagsByMailId[mail.id] = mail.flags;
    }
    return { status: "done", undo };
  });
  return { results, updates };
}

/**
 * Makes the changes the user approved. `accounts` is the complete list of
 * accounts they may touch. The results are in the order of `changes`.
 */
export async function applyMailChanges({
  accounts,
  changes,
  clientId,
  server = mailServer
}: {
  accounts: Account[];
  changes: MailChange[];
  clientId?: string;
  server?: MailServer;
}): Promise<ApplyChangesResponse> {
  const resultByChange = new Map<MailChange, MailChangeResult>();
  const updates = await Promise.all(
    accounts.map(async (account) => {
      const own = changes.filter((change) => change.accountId === account.id);
      if (own.length === 0) return [];
      const applied = await applyToAccount({ account, clientId, server }, own);
      own.forEach((change, index) => resultByChange.set(change, applied.results[index]!));
      return [applied.updates];
    })
  );
  return {
    results: changes.map(
      (change) =>
        resultByChange.get(change) ?? {
          status: "failed",
          error: "The assistant has no access to this account."
        }
    ),
    updates: updates.flat()
  };
}
