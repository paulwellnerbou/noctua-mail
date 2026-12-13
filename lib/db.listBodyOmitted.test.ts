import { expect, test } from "bun:test";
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

const accountId = "acc-list-body-omitted";
const server = { host: "mail.example.test", port: 993, secure: true, user: "o", password: "secret" };
const account: Account = {
  id: accountId,
  name: "Body omitted test",
  email: "owner@example.test",
  avatar: "",
  imap: server,
  smtp: server
};
const folder: Folder = { id: `${accountId}-inbox`, accountId, name: "Inbox", count: 0 };
const dateValue = Date.UTC(2026, 10, 20, 12, 0, 0);
const message: Message = {
  id: `${accountId}-m1`,
  accountId,
  folderId: folder.id,
  threadId: `${accountId}-t1`,
  messageId: "<m1@example.test>",
  subject: "Subject",
  from: "alice@example.test",
  to: "owner@example.test",
  preview: "Hello",
  date: new Date(dateValue).toISOString(),
  dateValue,
  body: "Hello"
};

test("list rows say that they leave the body out, thread messages carry it", async () => {
  await upsertAccount(account);
  await saveFoldersForAccount(accountId, [folder]);
  await upsertMessages(accountId, folder.id, [message], true);

  const page = { accountId, page: 1, pageSize: 10 };
  const lists = [
    await listMessages({ ...page, folderId: folder.id }),
    await listThreads({ ...page, folderId: folder.id }),
    await listRelatedMessages({ ...page, relatedId: message.id })
  ];
  for (const { items } of lists) {
    expect(items.map(({ id, body, bodyOmitted }) => ({ id, body, bodyOmitted }))).toEqual([
      { id: message.id, body: "", bodyOmitted: true }
    ]);
  }

  const thread = await listThreadMessages({ accountId, threadIds: [message.threadId] });
  expect(thread.items).toHaveLength(1);
  expect(thread.items[0].body).toBe("Hello");
  expect(thread.items[0].bodyOmitted).toBeUndefined();
});
