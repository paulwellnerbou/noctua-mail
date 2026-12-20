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

// Far from the day the tests run on, so the server's own day cannot give the
// expected groups by accident.
const todayStartMs = Date.UTC(2026, 1, 27, 23);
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

describe("grouping by the client's day", () => {
  test("splits Today and Yesterday at the given start in every list", async () => {
    const before = buildMessage("before", todayStartMs - MINUTE_MS);
    const after = buildMessage("after", todayStartMs + MINUTE_MS);
    await upsertAccount(account);
    await saveFoldersForAccount(accountId, [folder]);
    await upsertMessages(accountId, folder.id, [before, after]);

    const page = { accountId, page: 1, pageSize: 50, groupBy: "date", todayStartMs };
    const expectedKeys = { [before.id]: "Yesterday", [after.id]: "Today" };
    const expectedGroups = [
      { key: "Today", label: "Today", count: 1 },
      { key: "Yesterday", label: "Yesterday", count: 1 }
    ];
    const groupKeys = (items: Message[]) =>
      Object.fromEntries(items.map((item) => [item.id, item.groupKey]));

    for (const list of [listMessages, listThreads]) {
      const result = await list({ ...page, folderId: folder.id });
      expect(groupKeys(result.items)).toEqual(expectedKeys);
      expect(result.groups).toEqual(expectedGroups);
    }

    const related = await listRelatedMessages({ ...page, relatedId: before.id });
    expect(groupKeys(related.items)[before.id]).toBe("Yesterday");
    expect(related.groups).toContainEqual(expectedGroups[1]);

    const thread = await listThreadMessages({
      accountId,
      threadIds: [before.threadId, after.threadId],
      groupBy: "date",
      todayStartMs
    });
    expect(groupKeys(thread.items)).toEqual(expectedKeys);
  });
});
