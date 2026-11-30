import { randomUUID } from "crypto";
import { describe, expect, test } from "bun:test";
import { normalizeAttachmentFilenameKey } from "./attachmentFilenameKey";
import type { Account, Folder, Message } from "./data";
import { initAccountSchema } from "./db/schema";
import { dbModulePromise } from "./testDbHarness";

const {
  listMessages,
  listThreads,
  saveFoldersForAccount,
  upsertAccount,
  upsertMessages,
  withAccountDb
} = await dbModulePromise;

// The field list the web UI sends with every search.
const UI_SEARCH_FIELDS = ["participants", "subject", "body", "attachments"];

const DECOMPOSED_FILENAME = "Prüfungsübersicht 2026.pdf".normalize("NFD");
const UPPERCASE_FILENAME = "ÜBERSICHT ÄNDERUNGEN.xlsx";
const COMPOSED_FILENAME = "Señal año.pdf".normalize("NFC");
const PLAIN_FILENAME = "report.docx";

function buildAccount(accountId: string): Account {
  return {
    id: accountId,
    name: "Attachment filename search",
    email: "owner@example.test",
    avatar: "",
    imap: {
      host: "imap.example.test",
      port: 993,
      secure: true,
      user: "owner@example.test",
      password: "secret"
    },
    smtp: {
      host: "smtp.example.test",
      port: 465,
      secure: true,
      user: "owner@example.test",
      password: "secret"
    }
  };
}

function buildMessage(accountId: string, folderId: string, key: string, filename: string): Message {
  const id = `${accountId}-${key}`;
  const dateValue = Date.UTC(2026, 10, 20, 12, 0, 0);
  return {
    id,
    accountId,
    folderId,
    threadId: `${id}-thread`,
    messageId: `<${id}@example.test>`,
    subject: key,
    from: "alice@example.test",
    to: "owner@example.test",
    preview: key,
    date: new Date(dateValue).toISOString(),
    dateValue,
    body: key,
    attachments: [
      { id: `${id}-att`, filename, contentType: "application/octet-stream", size: 50_000, inline: false }
    ]
  };
}

async function seedAccount() {
  const accountId = `acc-attachment-filename-${randomUUID()}`;
  const folder: Folder = {
    id: `${accountId}-inbox`,
    accountId,
    name: "Inbox",
    count: 0,
    unreadCount: 0,
    specialUse: "\\Inbox"
  };
  await upsertAccount(buildAccount(accountId));
  await saveFoldersForAccount(accountId, [folder]);
  await upsertMessages(
    accountId,
    folder.id,
    [
      buildMessage(accountId, folder.id, "decomposed", DECOMPOSED_FILENAME),
      buildMessage(accountId, folder.id, "uppercase", UPPERCASE_FILENAME),
      buildMessage(accountId, folder.id, "composed", COMPOSED_FILENAME),
      buildMessage(accountId, folder.id, "plain", PLAIN_FILENAME)
    ],
    true
  );
  return accountId;
}

async function searchSubjects(accountId: string, query: string) {
  const messages = await listMessages({
    accountId,
    page: 1,
    pageSize: 50,
    query,
    fields: UI_SEARCH_FIELDS
  });
  const threads = await listThreads({
    accountId,
    page: 1,
    pageSize: 50,
    query,
    fields: UI_SEARCH_FIELDS
  });
  return {
    messages: messages.items.map((item) => item.subject).sort(),
    threads: threads.items.map((item) => item.subject).sort()
  };
}

async function expectMatches(accountId: string, query: string, subjects: string[]) {
  expect(await searchSubjects(accountId, query)).toEqual({ messages: subjects, threads: subjects });
}

describe("normalizeAttachmentFilenameKey", () => {
  test("gives composed and decomposed spellings the same key", () => {
    const composed = "Prüfungsübersicht.pdf".normalize("NFC");
    const decomposed = composed.normalize("NFD");
    expect(composed).not.toBe(decomposed);
    expect(normalizeAttachmentFilenameKey(composed)).toBe("prufungsubersicht.pdf");
    expect(normalizeAttachmentFilenameKey(decomposed)).toBe("prufungsubersicht.pdf");
  });

  test("lowercases letters outside ASCII", () => {
    expect(normalizeAttachmentFilenameKey("ÜBERSICHT ÑANDÚ.PDF")).toBe("ubersicht nandu.pdf");
  });

  test("keeps marks that tell letters of other scripts apart", () => {
    const voiced = "がくせい.pdf";
    expect(voiced.normalize("NFD")).not.toBe(voiced.normalize("NFC"));
    expect(normalizeAttachmentFilenameKey(voiced.normalize("NFD"))).toBe(
      normalizeAttachmentFilenameKey(voiced.normalize("NFC"))
    );
    expect(normalizeAttachmentFilenameKey(voiced)).not.toBe(
      normalizeAttachmentFilenameKey("かくせい.pdf")
    );
  });

  test("treats a missing filename as empty", () => {
    expect(normalizeAttachmentFilenameKey(null)).toBe("");
  });
});

describe("attachment filename search", () => {
  test("finds a decomposed filename from a normally typed term", async () => {
    const accountId = await seedAccount();
    await expectMatches(accountId, "Prüfungsübersicht".normalize("NFC"), ["decomposed"]);
  });

  test("finds a composed filename from a decomposed term", async () => {
    const accountId = await seedAccount();
    await expectMatches(accountId, "año".normalize("NFD"), ["composed"]);
  });

  test("ignores the case of accented letters", async () => {
    const accountId = await seedAccount();
    await expectMatches(accountId, "änderungen", ["uppercase"]);
    await expectMatches(accountId, "übersicht", ["decomposed", "uppercase"]);
  });

  test("ignores diacritics, like the body search", async () => {
    const accountId = await seedAccount();
    await expectMatches(accountId, "prufungsubersicht", ["decomposed"]);
    await expectMatches(accountId, "senal", ["composed"]);
  });

  test("still finds plain ASCII filenames", async () => {
    const accountId = await seedAccount();
    await expectMatches(accountId, "REPORT.docx", ["plain"]);
  });

  test("still finds a row whose key has not been written yet", async () => {
    const accountId = await seedAccount();
    await withAccountDb(accountId, (db) => {
      db.exec(`UPDATE attachments SET filenameKey = NULL`);
    });
    await expectMatches(accountId, "REPORT.docx", ["plain"]);
  });

  test("backfills the key on a database created before the column existed", async () => {
    const accountId = await seedAccount();
    await withAccountDb(accountId, (db) => {
      db.exec(`ALTER TABLE attachments DROP COLUMN filenameKey`);
      initAccountSchema(db);
    });

    const keys = (await withAccountDb(accountId, (db) =>
      db.prepare(`SELECT filename, filenameKey FROM attachments ORDER BY filename`).all()
    )) as Array<{ filename: string; filenameKey: string | null }>;
    expect(keys).toHaveLength(4);
    keys.forEach((row) => {
      expect(row.filenameKey).toBe(normalizeAttachmentFilenameKey(row.filename));
    });
    await expectMatches(accountId, "Prüfungsübersicht".normalize("NFC"), ["decomposed"]);
  });
});
