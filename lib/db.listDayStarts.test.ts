import { describe, expect, test } from "bun:test";
import type { Account, Folder, Message } from "./data";
import { dbModulePromise } from "./testDbHarness";

const {
  listMessages,
  listRelatedMessages,
  listThreadMessages,
  listThreads,
  saveFoldersForAccount,
  upsertAccount,
  upsertMessages
} = await dbModulePromise;

const accountId = "acc-list-today-start";
const folder: Folder = {
  id: `${accountId}-inbox`,
  accountId,
  name: "Inbox",
  count: 0,
  unreadCount: 0,
  specialUse: "\\Inbox"
};
const server = {
  port: 993,
  secure: true,
  user: "owner@example.test",
  password: "secret"
};
const account: Account = {
  id: accountId,
  name: "List day start test",
  email: "owner@example.test",
  avatar: "",
  imap: { host: "imap.example.test", ...server },
  smtp: { host: "smtp.example.test", ...server }
};

// The day after clocks went back in Germany: "Yesterday" is 25 hours long.
const dayStarts = {
  today: Date.parse("2026-10-26T00:00:00+01:00"),
  yesterday: Date.parse("2026-10-25T00:00:00+02:00"),
  weekAgo: Date.parse("2026-10-19T00:00:00+02:00")
};
const MINUTE_MS = 60_000;

function buildMessage(key: string, dateValue: number): Message {
  const id = `${accountId}-${key}`;
  return {
    id,
    accountId,
    folderId: folder.id,
    threadId: `${id}-thread`,
    messageId: `<${id}@example.test>`,
    subject: key,
    from: "alice@example.test",
    to: "owner@example.test",
    preview: key,
    date: new Date(dateValue).toISOString(),
    dateValue,
    body: key
  };
}

describe("grouping by the client's days", () => {
  test("changes group at each given midnight in every list", async () => {
    const boundaries = [
      ["today", dayStarts.today, "Today"],
      ["before-today", dayStarts.today - MINUTE_MS, "Yesterday"],
      ["yesterday", dayStarts.yesterday, "Yesterday"],
      ["before-yesterday", dayStarts.yesterday - MINUTE_MS, "This Week"],
      ["week-ago", dayStarts.weekAgo, "This Week"],
      ["before-week-ago", dayStarts.weekAgo - MINUTE_MS, "Older"]
    ] as const;
    const messages = boundaries.map(([key, dateValue]) => buildMessage(key, dateValue));
    await upsertAccount(account);
    await saveFoldersForAccount(accountId, [folder]);
    await upsertMessages(accountId, folder.id, messages);

    const page = { accountId, page: 1, pageSize: 50, groupBy: "date", dayStarts };
    const expectedKeys = Object.fromEntries(
      boundaries.map(([, , groupKey], index) => [messages[index].id, groupKey])
    );
    const groupKeys = (items: Message[]) =>
      Object.fromEntries(items.map((item) => [item.id, item.groupKey]));

    for (const list of [listMessages, listThreads]) {
      const result = await list({ ...page, folderId: folder.id });
      expect(groupKeys(result.items)).toEqual(expectedKeys);
      expect(result.groups?.map(({ key, count }) => [key, count])).toEqual([
        ["Today", 1],
        ["Yesterday", 2],
        ["This Week", 2],
        ["Older", 1]
      ]);
    }

    const beforeYesterday = messages[3];
    const related = await listRelatedMessages({ ...page, relatedId: beforeYesterday.id });
    expect(groupKeys(related.items)[beforeYesterday.id]).toBe("This Week");

    const thread = await listThreadMessages({
      accountId,
      threadIds: messages.map((message) => message.threadId),
      groupBy: "date",
      dayStarts
    });
    expect(groupKeys(thread.items)).toEqual(expectedKeys);
  });
});
