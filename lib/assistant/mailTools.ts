import { tool } from "ai";
import { z } from "zod";
import { enrichMessagesWithThreadTopics } from "@/app/api/_helpers/enrichMessagesWithThreadTopics";
import { fromCalendarTimeZoneWallDate } from "@/lib/calendarTimezones";
import {
  MAIL_CHANGE_ACTIONS,
  toTopicLabel,
  type ProposeChangesOutput,
  type TopicLabel
} from "@/lib/assistant/changes";
import { describeProposal, prepareProposal } from "@/lib/assistant/proposeChanges";
import type { Account, Attachment, Folder, Message } from "@/lib/data";
import { htmlMailToText } from "@/lib/mail/htmlMailToText";
import { folderPathLabel } from "@/lib/mailboxPaths";
import { hasDoneFlag, hasTodoFlag } from "@/lib/messageFlags";
import { getFolders, getMessageById, listMessages, listThreadMessages } from "@/lib/serverDb";
import { getFolderSpecialKind, isDraftsFolder, isSpamFolder, isTrashFolder } from "@/lib/specialFolders";
import { appendTopicTerms, resolveTopicSelectors } from "@/lib/topicSelectors";
import { listTopics } from "@/lib/topics";

const DEFAULT_ROWS_PER_ACCOUNT = 40;
const MAX_ROWS_PER_ACCOUNT = 100;
const MAX_PREVIEW_CHARS = 160;
const MAX_READ_MESSAGES = 10;
const MAX_THREAD_MESSAGES = 20;
const MAX_BODY_CHARS = 6_000;
const MAX_READ_CHARS = 40_000;

export type AssistantAccount = Pick<Account, "id" | "name" | "email">;

export type AssistantMailRow = {
  id: string;
  accountId: string;
  /** RFC Message-ID. Only the app needs it, to open the mail. */
  messageId?: string;
  threadId: string;
  folder: string;
  date: string;
  from: string;
  to: string;
  subject: string;
  preview?: string;
  category?: string;
  flags?: string[];
  attachments?: string[];
  /** The model gets only the names. */
  topics?: TopicLabel[];
  suggestedTopics?: TopicLabel[];
  body?: string;
  bodyTruncated?: boolean;
  /** Set when there is no text to read, for example in a mail made of images. */
  noText?: boolean;
};

export type SearchMailOutput = {
  mails: AssistantMailRow[];
  accounts: Array<{ accountId: string; total: number; hasMore: boolean }>;
};

export type ReadMailOutput = { mails: AssistantMailRow[]; omitted: number };

const DATE_DESCRIPTION =
  "YYYY-MM-DD, which means midnight at the start of that day for the user, or a full ISO 8601 time.";

/** Resolves a day to midnight in the user's time zone. */
export function parseDateBound(value: string | undefined, timeZone: string): number | undefined {
  if (!value) return undefined;
  const isDay = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`"${value}" is not a valid date.`);
  return (isDay ? fromCalendarTimeZoneWallDate(date, timeZone) : date).getTime();
}

function describeFlags(message: Message) {
  return [
    message.unread && "unread",
    message.answered && "answered",
    message.flagged && "flagged",
    hasTodoFlag(message.flags) && "todo",
    hasDoneFlag(message.flags) && "done"
  ].filter((flag): flag is string => Boolean(flag));
}

function toRow(message: Message, foldersById: Map<string, Folder>): AssistantMailRow {
  const nonEmpty = <T,>(values: T[]) => (values.length > 0 ? values : undefined);
  const folder = foldersById.get(message.folderId);
  return {
    id: message.id,
    accountId: message.accountId,
    messageId: message.messageId,
    threadId: message.threadId,
    folder: folder ? folderPathLabel(folder, foldersById) : message.folderId,
    date: new Date(message.dateValue).toISOString(),
    from: message.from,
    to: message.to,
    subject: message.subject,
    category: message.category || undefined,
    flags: nonEmpty(describeFlags(message)),
    topics: nonEmpty((message.topics ?? []).map(toTopicLabel)),
    suggestedTopics: nonEmpty((message.topicSuggestions ?? []).map(toTopicLabel))
  };
}

function listAttachmentNames(attachments?: Attachment[]) {
  const names = (attachments ?? []).filter((entry) => !entry.inline).map((entry) => entry.filename);
  return names.length > 0 ? names : undefined;
}

async function loadFoldersById(accountId: string) {
  return new Map((await getFolders(accountId)).map((folder) => [folder.id, folder]));
}

const topicNames = (topics?: TopicLabel[]) => topics?.map((topic) => topic.name);

function withoutAppFields<T extends { mails: AssistantMailRow[] }>(output: T) {
  return {
    type: "json" as const,
    // Through JSON, so that undefined fields are left out as the type demands.
    value: JSON.parse(
      JSON.stringify({
        ...output,
        mails: output.mails.map((mail) => ({
          ...mail,
          messageId: undefined,
          topics: topicNames(mail.topics),
          suggestedTopics: topicNames(mail.suggestedTopics)
        }))
      })
    )
  };
}

/**
 * The tools of the assistant. None of them changes mail: propose_changes only
 * fills the card on which the user decides. `accounts` is the complete list of
 * accounts they may touch; ids from the model are checked against it.
 */
export function createMailTools({
  accounts,
  timeZone
}: {
  accounts: AssistantAccount[];
  timeZone: string;
}) {
  const requireAccount = (accountId: string) => {
    const account = accounts.find((entry) => entry.id === accountId);
    if (!account) throw new Error(`Unknown accountId "${accountId}".`);
    return account;
  };
  const selectAccounts = (accountId?: string) =>
    accountId ? [requireAccount(accountId)] : accounts;
  const accountIdSchema = z
    .string()
    .optional()
    .describe("Limit to one account. Leave out to cover all accounts.");

  return {
    list_folders: tool({
      description:
        "Lists the mail folders with their ids, message counts and special use (inbox, sent, junk, ...).",
      inputSchema: z.object({ accountId: accountIdSchema }),
      execute: async ({ accountId }) => ({
        accounts: await Promise.all(
          selectAccounts(accountId).map(async ({ id }) => {
            const foldersById = await loadFoldersById(id);
            return {
              accountId: id,
              folders: [...foldersById.values()].map((folder) => ({
                id: folder.id,
                name: folderPathLabel(folder, foldersById),
                specialUse: getFolderSpecialKind(folder),
                count: folder.count,
                unread: folder.unreadCount ?? 0
              }))
            };
          })
        )
      })
    }),

    list_topics: tool({
      description: "Lists the topics (the user's labels for mail threads) of each account.",
      inputSchema: z.object({ accountId: accountIdSchema }),
      execute: async ({ accountId }) => ({
        accounts: await Promise.all(
          selectAccounts(accountId).map(async ({ id }) => ({
            accountId: id,
            topics: (await listTopics(id)).map(toTopicLabel)
          }))
        )
      }),
      toModelOutput: ({ output }) => ({
        type: "json" as const,
        value: {
          accounts: output.accounts.map(({ accountId, topics }) => ({
            accountId,
            topics: topics.map((topic) => topic.name)
          }))
        }
      })
    }),

    search_mail: tool({
      description:
        "Lists or searches mails, newest first, as short rows (sender, subject, preview, folder, state). " +
        "Without a folderId it covers every folder except trash, spam and drafts. " +
        "Each account returns up to `limit` rows; `accounts` reports the total per account and whether more pages exist.",
      inputSchema: z.object({
        accountId: accountIdSchema,
        folderId: z.string().optional().describe("From list_folders. Needs accountId."),
        query: z.string().optional().describe("Words to find in subject, sender, recipients and body."),
        from: z.array(z.string()).optional().describe("Sender names or addresses."),
        participants: z
          .array(z.string())
          .optional()
          .describe("Names or addresses in From, To, Cc or Bcc."),
        topics: z.array(z.string()).optional().describe("Topic names. Needs accountId."),
        since: z.string().optional().describe(`Only mails from then on. ${DATE_DESCRIPTION}`),
        until: z.string().optional().describe(`Only mails before then. ${DATE_DESCRIPTION}`),
        states: z
          .array(z.enum(["unread", "unanswered", "flagged", "todo", "attachments"]))
          .optional()
          .describe("Only mails that are in all of these states."),
        includeTopicSuggestions: z
          .boolean()
          .optional()
          .describe("Add the topics the app would suggest for threads that have none."),
        limit: z.number().int().min(1).max(MAX_ROWS_PER_ACCOUNT).optional(),
        page: z.number().int().min(1).optional()
      }),
      execute: async (args): Promise<SearchMailOutput> => {
        if (!args.accountId && (args.folderId || args.topics?.length)) {
          throw new Error("folderId and topics need an accountId.");
        }
        const dateRange = {
          sinceMs: parseDateBound(args.since, timeZone),
          untilMs: parseDateBound(args.until, timeZone)
        };
        const page = args.page ?? 1;
        const pageSize = args.limit ?? DEFAULT_ROWS_PER_ACCOUNT;

        const results = await Promise.all(
          selectAccounts(args.accountId).map(async (account) => {
            const foldersById = await loadFoldersById(account.id);
            const folders = [...foldersById.values()];
            if (args.folderId && !foldersById.has(args.folderId)) {
              throw new Error(`Unknown folderId "${args.folderId}".`);
            }
            const topicIds = await resolveTopicSelectors(account.id, args.topics ?? []);
            const result = await listMessages({
              accountId: account.id,
              folderId: args.folderId,
              page,
              pageSize,
              query: appendTopicTerms(args.query ?? "", topicIds),
              from: args.from,
              participants: args.participants,
              badges: args.states,
              dateRange,
              flaggedFirst: false,
              excludedFolderIds: args.folderId
                ? []
                : folders
                    .filter(
                      (folder) =>
                        isTrashFolder(folder.id, folders) ||
                        isSpamFolder(folder.id, folders) ||
                        isDraftsFolder(folder.id, folders)
                    )
                    .map((folder) => folder.id)
            });
            await enrichMessagesWithThreadTopics(result.items, {
              accountId: account.id,
              accountEmail: account.email,
              includeSuggestions: args.includeTopicSuggestions
            });
            return {
              account: {
                accountId: account.id,
                total: result.total ?? 0,
                hasMore: Boolean(result.hasMore)
              },
              mails: result.items.map((message) => ({
                ...toRow(message, foldersById),
                preview: message.preview?.slice(0, MAX_PREVIEW_CHARS)
              }))
            };
          })
        );
        return {
          mails: results
            .flatMap((entry) => entry.mails)
            .sort((a, b) => b.date.localeCompare(a.date)),
          accounts: results.map((entry) => entry.account)
        };
      },
      toModelOutput: ({ output }) => withoutAppFields(output)
    }),

    read_mail: tool({
      description:
        `Returns the full text of up to ${MAX_READ_MESSAGES} mails of one account, or with wholeThread the conversations they belong to. ` +
        "Long texts are cut (bodyTruncated); `omitted` counts mails left out for length. " +
        "noText marks mails without readable text, for example made of images only: say so instead of guessing.",
      inputSchema: z.object({
        accountId: z.string(),
        ids: z.array(z.string()).min(1).max(MAX_READ_MESSAGES).describe("Mail ids from search_mail."),
        wholeThread: z.boolean().optional()
      }),
      execute: async ({ accountId, ids, wholeThread }): Promise<ReadMailOutput> => {
        requireAccount(accountId);
        const threadIds = wholeThread
          ? (await Promise.all(ids.map((id) => getMessageById(accountId, id))))
              .map((message) => message?.threadId ?? "")
              .filter(Boolean)
          : [];
        const { items } = await listThreadMessages({ accountId, threadIds, messageIds: ids });
        if (items.length === 0) throw new Error("No such mail in this account.");

        const foldersById = await loadFoldersById(accountId);
        const newestFirst = [...items].sort((a, b) => b.dateValue - a.dateValue);
        const mails: AssistantMailRow[] = [];
        let remaining = MAX_READ_CHARS;
        for (const message of newestFirst.slice(0, MAX_THREAD_MESSAGES)) {
          if (remaining <= 0) break;
          const text = message.body?.trim() || htmlMailToText(message.htmlBody ?? "");
          const body = text.slice(0, Math.min(MAX_BODY_CHARS, remaining));
          remaining -= body.length;
          mails.push({
            ...toRow(message, foldersById),
            attachments: listAttachmentNames(message.attachments),
            body,
            bodyTruncated: body.length < text.length || undefined,
            noText: !text || undefined
          });
        }
        return { mails, omitted: newestFirst.length - mails.length };
      },
      toModelOutput: ({ output }) => withoutAppFields(output)
    }),

    propose_changes: tool({
      description:
        "Shows the user a card with changes to their mail and an Apply button. Nothing changes until the user clicks it. " +
        "A later turn of the conversation shows the status of every change: proposed, done, failed, skipped (the user unticked it) or undone.",
      inputSchema: z.object({
        changes: z
          .array(
            z.object({
              accountId: z.string(),
              ids: z.array(z.string()).min(1).describe("Mail ids from search_mail."),
              action: z.enum(MAIL_CHANGE_ACTIONS),
              target: z
                .string()
                .optional()
                .describe(
                  "For move the folder id from list_folders, for add_topic and remove_topic the topic name from list_topics. Otherwise leave it out."
                )
            })
          )
          .min(1)
          .describe("Topics belong to threads, so a topic change covers the whole thread of a mail.")
      }),
      execute: async ({ changes }): Promise<ProposeChangesOutput> =>
        prepareProposal(
          changes.map((request) => ({ ...request, accountId: requireAccount(request.accountId).id }))
        ),
      toModelOutput: ({ output }) => describeProposal(output)
    })
  };
}

export type AssistantTools = ReturnType<typeof createMailTools>;
