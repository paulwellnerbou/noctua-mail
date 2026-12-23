import { randomUUID } from "crypto";
import { describe, expect, test } from "bun:test";
import type { Account, Folder } from "@/lib/data";
import { dbModulePromise } from "@/lib/testDbHarness";
import type { MailChange, MailChangeAction } from "./changes";

const db = await dbModulePromise;
const { applyMailChanges } = await import("./applyChanges");

type MailServer = NonNullable<Parameters<typeof applyMailChanges>[0]["server"]>;

/** Stands in for the mail server: changes the local copy as its answer would. */
function createServer({ refuses = [] as string[], breaksOn = [] as string[] } = {}) {
  const log: string[] = [];
  let nextUid = 100;
  const server: MailServer = {
    async setFlag({ accountId, targets, flag, keyword, value }) {
      if (targets.length === 0) return [];
      const name = keyword ?? (flag === "seen" ? "\\Seen" : "\\Flagged");
      const step = `${value ? "+" : "-"}${name}`;
      log.push(`${step} ${targets.length}`);
      if (breaksOn.includes(name) || breaksOn.includes(step)) throw new Error("connection lost");
      if (refuses.includes(name) || refuses.includes(step)) return [];
      const results = targets.map((target) => ({
        messageId: target.messageId,
        flags: [...target.flags.filter((entry) => entry !== name), ...(value ? [name] : [])]
      }));
      await db.bulkUpdateMessageFlags(
        accountId,
        results.map(({ messageId, flags }) => ({ id: messageId, flags }))
      );
      return results;
    },
    async moveMails({ accountId, messageIds, destinationFolder }) {
      log.push(`move ${messageIds.length} ${destinationFolder.name}`);
      if (refuses.includes(destinationFolder.name)) return messageIds.map((messageId) => ({ messageId }));
      for (const id of messageIds) {
        nextUid += 1;
        await db.updateMessageFolder(accountId, id, destinationFolder.id, destinationFolder.name, nextUid);
      }
      return messageIds.map((messageId) => ({ messageId }));
    }
  };
  return { server, log };
}

async function seed(flagsByMail: Record<string, string[]>) {
  const accountId = `acc-${randomUUID()}`;
  const connection = { host: "mail.example.test", port: 993, secure: true, user: "", password: "" };
  const account: Account = {
    id: accountId,
    name: "Test",
    email: "owner@example.test",
    avatar: "",
    imap: connection,
    smtp: connection
  };
  await db.upsertAccount(account);
  const folder = (name: string): Folder => ({ id: `${accountId}:${name}`, accountId, name, count: 0 });
  await db.saveFoldersForAccount(accountId, [folder("INBOX"), folder("Bills")]);
  await db.upsertMessages(
    accountId,
    `${accountId}:INBOX`,
    Object.entries(flagsByMail).map(([id, flags], index) => ({
      id,
      accountId,
      folderId: `${accountId}:INBOX`,
      mailboxPath: "INBOX",
      threadId: `thread-${id}`,
      messageId: `<${id}@example.test>`,
      subject: id,
      from: "sender@example.test",
      to: "owner@example.test",
      preview: "",
      date: "2026-12-01T08:00:00.000Z",
      dateValue: Date.parse("2026-12-01T08:00:00.000Z"),
      body: "",
      imapUid: index + 1,
      flags
    }))
  );
  const change = (mailId: string, action: MailChangeAction, folderName?: string): MailChange => ({
    accountId,
    mailId,
    action,
    ...(folderName ? { target: `${accountId}:${folderName}` } : {})
  });
  const stateOf = async (id: string) => {
    const [mail] = await db.getStoredMessagesByIds(accountId, [id]);
    return { folder: mail?.folderId.slice(accountId.length + 1), flags: [...(mail?.flags ?? [])].sort() };
  };
  return { account, change, stateOf };
}

describe("applyMailChanges", () => {
  test("flags before it moves, in batches, and the undo leads back", async () => {
    const { account, change, stateOf } = await seed({ a: [], b: ["\\Seen"], c: ["$Done"] });
    const { server, log } = createServer();
    const { results, updates } = await applyMailChanges({
      accounts: [account],
      server,
      changes: [
        change("a", "move", "Bills"),
        change("b", "move", "Bills"),
        change("a", "mark_read"),
        change("b", "mark_read"),
        change("c", "mark_todo")
      ]
    });
    expect(results.map((result) => result.status)).toEqual([
      "done",
      "done",
      "done",
      "unchanged",
      "done"
    ]);
    expect(log).toEqual(["+\\Seen 1", "+$Todo 1", "-$Done 1", "move 2 Bills"]);
    expect(await stateOf("a")).toEqual({ folder: "Bills", flags: ["\\Seen"] });
    expect(await stateOf("c")).toEqual({ folder: "INBOX", flags: ["$Todo"] });
    expect(updates[0]?.movedIds).toEqual(["a", "b"]);
    expect(updates[0]?.flagsByMailId).toEqual({ a: ["\\Seen"], c: ["$Todo"] });

    const undo = results.flatMap((result) => (result.undo ? [result.undo] : []));
    const undone = await applyMailChanges({ accounts: [account], server, changes: undo });
    expect(undone.results.every((result) => result.status === "done")).toBe(true);
    expect(await stateOf("a")).toEqual({ folder: "INBOX", flags: [] });
    expect(await stateOf("b")).toEqual({ folder: "INBOX", flags: ["\\Seen"] });
    expect(await stateOf("c")).toEqual({ folder: "INBOX", flags: ["$Done"] });
  });

  test("reports what the mail server refused and still makes the rest", async () => {
    const { account, change, stateOf } = await seed({ a: [], b: [] });
    const { server } = createServer({ refuses: ["\\Flagged", "Bills"] });
    const { results } = await applyMailChanges({
      accounts: [account],
      server,
      changes: [
        change("a", "flag"),
        change("a", "mark_read"),
        change("b", "move", "Bills"),
        change("missing", "flag"),
        change("b", "move", "Gone")
      ]
    });
    expect(results.map((result) => result.status)).toEqual([
      "failed",
      "done",
      "failed",
      "failed",
      "failed"
    ]);
    expect(results.map((result) => result.error ?? "")).toEqual([
      expect.stringContaining("did not make"),
      "",
      expect.stringContaining("did not make"),
      expect.stringContaining("mail no longer exists"),
      expect.stringContaining("folder no longer exists")
    ]);
    expect(await stateOf("a")).toEqual({ folder: "INBOX", flags: ["\\Seen"] });
  });

  test("a refused to-do keeps the earlier state", async () => {
    const { account, change, stateOf } = await seed({ a: ["$Done"] });
    const { server } = createServer({ refuses: ["$Todo"] });
    const { results } = await applyMailChanges({
      accounts: [account],
      server,
      changes: [change("a", "mark_todo")]
    });
    expect(results[0]?.status).toBe("failed");
    expect(await stateOf("a")).toEqual({ folder: "INBOX", flags: ["$Done"] });
  });

  for (const failure of ["refuses", "breaksOn"]) {
    test(`a to-do change that can neither finish nor be taken back is failed (${failure})`, async () => {
      const { account, change } = await seed({ a: ["$Done"], b: ["$Todo"] });
      const { server } = createServer({ [failure]: ["-$Done", "-$Todo"] });
      const { results, updates } = await applyMailChanges({
        accounts: [account],
        server,
        changes: [change("a", "mark_todo"), change("b", "mark_done")]
      });
      expect(results.map((result) => result.status)).toEqual(["failed", "failed"]);
      expect(updates[0]?.flagsByMailId).toEqual({});
    });
  }

  test("a to-do change that fails halfway is taken back, and others go through", async () => {
    const { account, change, stateOf } = await seed({
      a: ["$Done", "\\Seen"],
      b: [],
      c: ["$Done", "$Todo"]
    });
    const { server, log } = createServer({ refuses: ["-$Done"] });
    const { results } = await applyMailChanges({
      accounts: [account],
      server,
      changes: [change("a", "mark_todo"), change("b", "mark_todo"), change("c", "clear_todo")]
    });
    expect(results.map((result) => result.status)).toEqual(["failed", "done", "failed"]);
    expect(log).toEqual(["+$Todo 2", "-$Done 1", "-$Todo 1", "-$Todo 1", "-$Done 1", "+$Todo 1"]);
    expect(await stateOf("a")).toEqual({ folder: "INBOX", flags: ["$Done", "\\Seen"] });
    expect(await stateOf("b")).toEqual({ folder: "INBOX", flags: ["$Todo"] });
    expect(await stateOf("c")).toEqual({ folder: "INBOX", flags: ["$Done", "$Todo"] });
  });

  test("a lost connection fails one change and not the others", async () => {
    const { account, change } = await seed({ a: [] });
    const { server } = createServer({ breaksOn: ["\\Flagged"] });
    const { results } = await applyMailChanges({
      accounts: [account],
      server,
      changes: [change("a", "flag"), change("a", "mark_read")]
    });
    expect(results.map((result) => result.status)).toEqual(["failed", "done"]);
  });

  test("leaves a mail alone that the mail server does not have yet", async () => {
    const { account, change, stateOf } = await seed({ a: [] });
    await db.updateMessageFolder(account.id, "a", `${account.id}:INBOX`, "INBOX", null);
    const { server, log } = createServer();
    const { results } = await applyMailChanges({
      accounts: [account],
      server,
      changes: [change("a", "mark_read")]
    });
    expect(results[0]?.error).toContain("not in sync");
    expect(log).toEqual([]);
    expect(await stateOf("a")).toEqual({ folder: "INBOX", flags: [] });
  });
});
