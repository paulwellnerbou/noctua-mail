import { randomUUID } from "crypto";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, test } from "bun:test";
import type { ImapFlow } from "imapflow";
import "./testDbHarness";
import type { Account, Folder } from "./data";
import {
  getFolders,
  getMailboxState,
  listFolderMessageUidAndFlagRows,
  saveFoldersForAccount,
  saveMailboxState,
  saveWatchedMailboxState,
  stageMessageMoves,
  upsertAccount
} from "./db";
import { planImapNewSyncFolders } from "./mail/imap";
import {
  __resetImapConnectionPoolForTests,
  releasePooledImapClient
} from "./mail/imap/connectionPool";
import { MAX_REPAIR_BACKFILL_UIDS, runSyncOperation } from "./syncOperation";
import type { SyncPayload } from "./syncOperation/types";

const DAY_MS = 1000 * 60 * 60 * 24;
const OLD_UIDS = [3, 5, 9];

type RemoteMessage = { uid: number; date: Date };

/** Whether an IMAP UID set such as "3,7:9,12:*" contains the UID. */
function isInUidSet(uidSet: string, uid: number) {
  return uidSet.split(",").some((part) => {
    const [first, last = first] = part.split(":");
    return uid >= Number(first) && (last === "*" || uid <= Number(last));
  });
}

const messageIdOf = (message: RemoteMessage, accountId: string) =>
  `<${accountId}-${message.uid}@example.test>`;

function buildSource(message: RemoteMessage, accountId: string, recipient: string) {
  return [
    "From: sender@example.test",
    `To: ${recipient}`,
    `Subject: Synthetic ${message.uid}`,
    `Message-ID: ${messageIdOf(message, accountId)}`,
    `Date: ${message.date.toUTCString()}`,
    "",
    "Synthetic body"
  ].join("\r\n");
}

/** One mailbox on a mail server, reached through the connection the pool holds. */
class FakeMailServer {
  readonly path = "Archive";
  readonly downloadedUids: number[] = [];
  readonly highestModSeq = "700";
  uidNext = 1;
  uidValidity = BigInt(1);
  /** The connection breaks when a sync downloads more than this. */
  downloadLimit = Infinity;
  private messages: RemoteMessage[] = [];

  constructor(private readonly account: Account) {}

  deliver(uid: number, ageInDays: number) {
    this.messages.push({ uid, date: new Date(Date.now() - ageInDays * DAY_MS) });
    this.uidNext = Math.max(this.uidNext, uid + 1);
  }

  expungeAll() {
    this.messages = [];
  }

  /** What a rebuilt mailbox does: the same kind of mail under other UIDs. */
  renumber(uids: number[], ageInDays: number) {
    this.expungeAll();
    this.uidNext = 1;
    this.uidValidity += BigInt(1);
    uids.forEach((uid) => this.deliver(uid, ageInDays));
  }

  /** Every sync closes its connection, so each one needs this before it. */
  poolConnection() {
    __resetImapConnectionPoolForTests();
    const read = (message: RemoteMessage, query: { source?: boolean }) => {
      if (query.source) {
        if (this.downloadedUids.length >= this.downloadLimit) {
          throw new Error("Synthetic connection loss");
        }
        this.downloadedUids.push(message.uid);
      }
      return {
        uid: message.uid,
        flags: new Set(["\\Seen"]),
        internalDate: message.date,
        envelope: { messageId: messageIdOf(message, this.account.id), date: message.date },
        source: query.source
          ? Buffer.from(buildSource(message, this.account.id, this.account.email))
          : undefined
      };
    };
    const messages = () => this.messages;
    const openMailbox = () => ({
      path: this.path,
      exists: this.messages.length,
      uidNext: this.uidNext,
      uidValidity: this.uidValidity,
      highestModseq: BigInt(this.highestModSeq)
    });
    const client = Object.assign(new EventEmitter(), {
      usable: true,
      mailbox: false as false | ReturnType<typeof openMailbox>,
      list: async () => [{ path: this.path, delimiter: "/", flags: new Set<string>() }],
      status: async () => ({
        path: this.path,
        messages: this.messages.length,
        uidNext: this.uidNext,
        uidValidity: this.uidValidity
      }),
      mailboxOpen: async () => (client.mailbox = openMailbox()),
      async *fetch(range: string | { since?: Date }, query: { source?: boolean }) {
        for (const message of messages()) {
          const matches =
            typeof range === "string"
              ? isInUidSet(range, message.uid)
              : !range.since || message.date >= range.since;
          if (matches) yield read(message, query);
        }
      },
      fetchOne: async (uid: string, query: { source?: boolean }) => {
        const message = this.messages.find((item) => item.uid === Number(uid));
        return message ? read(message, query) : false;
      },
      logout: async () => {}
    });
    releasePooledImapClient(this.account, client as unknown as ImapFlow, {
      accountId: this.account.id
    });
  }
}

async function setUp() {
  const accountId = `acc-older-mail-${randomUUID()}`;
  const connection = {
    host: "imap.example.test",
    port: 993,
    secure: true,
    user: "owner@example.test",
    password: "synthetic"
  };
  const account: Account = {
    id: accountId,
    name: "Older Mail Test",
    email: "owner@example.test",
    avatar: "",
    imap: connection,
    smtp: connection
  };
  await upsertAccount(account);
  const server = new FakeMailServer(account);
  const folder: Folder = {
    id: `${accountId}:${server.path}`,
    accountId,
    name: server.path,
    count: 0
  };
  await saveFoldersForAccount(accountId, [folder]);

  const sync = (mode: "new" | "recent" | "repair", nextPart?: Partial<SyncPayload>) => {
    server.poolConnection();
    return runSyncOperation({ accountId, folderId: folder.id, mode, ...nextPart });
  };
  const countStored = async () =>
    (await getFolders(accountId)).find((item) => item.id === folder.id)?.count;
  /** What "Sync" in the app and the `check_new_mail` tool do. */
  const checkForMail = async () => {
    server.poolConnection();
    const [decision] = await planImapNewSyncFolders(account, [folder.id]);
    const newMail = decision.skip ? undefined : (await sync("new")).newMessages;
    if (decision.missesOlderMail) await sync("repair");
    return { ...decision, newUids: (newMail ?? []).map(({ uid }) => uid) };
  };
  /** A sync whose connection breaks after some downloads. */
  const syncUntilCutOff = async (mode: "recent" | "repair", downloads: number) => {
    server.downloadLimit = downloads;
    const error = await sync(mode).then(
      () => null,
      (reason: unknown) => reason
    );
    expect(String(error)).toContain("Synthetic connection loss");
    server.downloadLimit = Infinity;
  };
  return { accountId, folder, server, sync, syncUntilCutOff, countStored, checkForMail };
}

afterEach(() => __resetImapConnectionPoolForTests());

describe("folders that held mail before their first sync", () => {
  test("a first sync in new mode loads the existing mail", async () => {
    const { server, sync, countStored } = await setUp();
    OLD_UIDS.forEach((uid) => server.deliver(uid, 400));

    await sync("new");

    expect(await countStored()).toBe(OLD_UIDS.length);
  });

  test("a check for mail loads the existing mail of a folder it has never synced", async () => {
    const { server, checkForMail, countStored } = await setUp();
    OLD_UIDS.forEach((uid) => server.deliver(uid, 400));

    await checkForMail();

    expect(await countStored()).toBe(OLD_UIDS.length);
  });

  test("a check for mail after a first sync in recent mode loads what that left out", async () => {
    const { server, sync, checkForMail, countStored } = await setUp();
    OLD_UIDS.forEach((uid) => server.deliver(uid, 400));
    server.deliver(12, 2);

    await sync("recent");
    expect(server.downloadedUids).toEqual([12]);

    await checkForMail();

    expect(await countStored()).toBe(OLD_UIDS.length + 1);
    expect([...server.downloadedUids].sort((a, b) => a - b)).toEqual([...OLD_UIDS, 12]);
  });

  test("missing mail is found when newer mail left the server before it was synced", async () => {
    const { server, sync, checkForMail, countStored } = await setUp();
    OLD_UIDS.forEach((uid) => server.deliver(uid, 400));
    server.deliver(12, 2);
    await sync("recent");
    server.uidNext = 30;

    await checkForMail();
    await checkForMail();

    expect(await countStored()).toBe(OLD_UIDS.length + 1);
  });

  test("an empty folder recovers whose mail already counts as known", async () => {
    const { accountId, folder, server, checkForMail, countStored } = await setUp();
    OLD_UIDS.forEach((uid) => server.deliver(uid, 400));
    await saveMailboxState({
      accountId,
      folderId: folder.id,
      mailboxPath: server.path,
      uidValidity: "1",
      highestUid: server.uidNext - 1
    });

    await checkForMail();

    expect(await countStored()).toBe(OLD_UIDS.length);
  });
});

describe("new mail", () => {
  test("in a folder that was emptied is reported as new", async () => {
    const { accountId, folder, server, sync, checkForMail, countStored } = await setUp();
    OLD_UIDS.forEach((uid) => server.deliver(uid, 400));
    await sync("repair");
    server.expungeAll();
    await sync("repair");
    expect(await listFolderMessageUidAndFlagRows(accountId, folder.id)).toEqual([]);

    server.deliver(12, 0);

    expect(await checkForMail()).toMatchObject({ newUids: [12], missesOlderMail: false });
    expect(await countStored()).toBe(1);
  });

  test("in a folder that also misses older mail is reported as new", async () => {
    const { server, sync, checkForMail, countStored } = await setUp();
    OLD_UIDS.forEach((uid) => server.deliver(uid, 400));
    server.deliver(12, 2);
    await sync("recent");
    server.deliver(13, 0);

    expect(await checkForMail()).toMatchObject({ newUids: [13], missesOlderMail: true });
    expect(await countStored()).toBe(OLD_UIDS.length + 2);
  });

  test("does not include what a never synced folder already holds", async () => {
    const { server, checkForMail } = await setUp();
    OLD_UIDS.forEach((uid) => server.deliver(uid, 400));

    expect(await checkForMail()).toMatchObject({ newUids: [], missesOlderMail: true });
  });
});

describe("older mail in a repair", () => {
  test("ends at the highest UID known before", async () => {
    const { server, sync } = await setUp();
    server.deliver(3, 60);
    server.deliver(12, 2);
    await sync("recent");
    server.deliver(13, 60);

    expect((await sync("repair")).olderMailUpToUid).toBe(12);
  });

  test("is all that a never synced folder holds", async () => {
    const { server, sync } = await setUp();
    OLD_UIDS.forEach((uid) => server.deliver(uid, 60));

    expect((await sync("repair")).olderMailUpToUid).toBe(Math.max(...OLD_UIDS));
  });
});

describe("a repair in several parts", () => {
  test("still knows in a later part which mail is older", async () => {
    const { server, sync } = await setUp();
    const half = MAX_REPAIR_BACKFILL_UIDS / 2;
    const known = half + 1;
    for (let uid = 1; uid < known; uid += 1) server.deliver(uid, 400);
    server.deliver(known, 2);
    await sync("recent");
    for (let uid = known + 1; uid <= known + 1 + half; uid += 1) server.deliver(uid, 60);

    const { continueAfterUid, olderMailUpToUid } = await sync("repair");
    expect(olderMailUpToUid).toBe(known);
    server.downloadedUids.length = 0;
    const lastPart = await sync("repair", { backfillAfterUid: continueAfterUid, olderMailUpToUid });

    expect(server.downloadedUids).toEqual([known + 1]);
    expect(lastPart.olderMailUpToUid).toBe(known);
  });

  test("marks the folder as complete only after the last part", async () => {
    const { accountId, folder, server, sync, countStored, checkForMail } = await setUp();
    const total = MAX_REPAIR_BACKFILL_UIDS + 1;
    for (let uid = 1; uid <= total; uid += 1) server.deliver(uid, 400);

    const { continueAfterUid } = await sync("repair");

    expect(continueAfterUid).toBe(MAX_REPAIR_BACKFILL_UIDS);
    expect(await getMailboxState(accountId, folder.id)).toMatchObject({
      highestModSeq: null,
      highestUid: total
    });

    // The next part is lost, as after a server restart.
    expect(await checkForMail()).toMatchObject({ newUids: [], missesOlderMail: true });

    expect(await countStored()).toBe(total);
    expect(await getMailboxState(accountId, folder.id)).toMatchObject({
      highestModSeq: server.highestModSeq,
      highestUid: total
    });
  });
});

describe("a repair that was cut off", () => {
  test("leaves a folder incomplete that counted as complete before", async () => {
    const { accountId, folder, server, sync, syncUntilCutOff, checkForMail, countStored } =
      await setUp();
    OLD_UIDS.forEach((uid) => server.deliver(uid, 400));
    server.deliver(12, 2);
    await sync("recent");
    expect((await getMailboxState(accountId, folder.id))?.highestModSeq).toBe(server.highestModSeq);
    server.deliver(13, 0);

    server.downloadedUids.length = 0;
    await syncUntilCutOff("repair", 1);

    expect(await getMailboxState(accountId, folder.id)).toMatchObject({
      highestModSeq: null,
      highestUid: 12
    });
    expect(await checkForMail()).toMatchObject({ newUids: [13], missesOlderMail: true });
    expect(await countStored()).toBe(OLD_UIDS.length + 2);
    expect((await getMailboxState(accountId, folder.id))?.highestModSeq).toBe(server.highestModSeq);
  });
});

describe("a first sync that was cut off", () => {
  test("leaves the rest of a repair as older mail", async () => {
    const { server, sync, syncUntilCutOff, checkForMail, countStored } = await setUp();
    const total = 400;
    for (let uid = 1; uid <= total; uid += 1) server.deliver(uid, 400);
    await syncUntilCutOff("repair", total - 1);
    expect(await countStored()).toBeGreaterThan(0);

    expect((await sync("new")).newMessages ?? []).toEqual([]);
    expect(await checkForMail()).toMatchObject({ newUids: [], missesOlderMail: true });

    expect(await countStored()).toBe(total);
  });

  test("is made up for by the next sync in new mode", async () => {
    const { server, sync, syncUntilCutOff, countStored } = await setUp();
    OLD_UIDS.forEach((uid) => server.deliver(uid, 2));
    await syncUntilCutOff("recent", 1);
    expect(await countStored()).toBe(0);
    server.deliver(12, 0);

    const { newMessages } = await sync("new");

    expect(await countStored()).toBe(OLD_UIDS.length + 1);
    expect(newMessages?.map(({ uid }) => uid)).toEqual([12]);
  });
});

describe("a mailbox that the server has numbered anew", () => {
  test("holds only older mail for a repair, also after it was watched", async () => {
    const { accountId, folder, server, sync } = await setUp();
    OLD_UIDS.forEach((uid) => server.deliver(uid, 60));
    await sync("repair");
    server.renumber([1, 2, 20, 30], 60);
    await saveWatchedMailboxState({
      accountId,
      folderId: folder.id,
      mailboxPath: server.path,
      uidValidity: server.uidValidity.toString(),
      highestModSeq: "800",
      supportsQresync: true
    });

    expect((await sync("repair")).olderMailUpToUid).toBe(30);
    expect((await getMailboxState(accountId, folder.id))?.uidValidity).toBe("2");
  });

  test("is still recognized after a sync in new mode, which reports no new mail", async () => {
    const { accountId, folder, server, sync } = await setUp();
    OLD_UIDS.forEach((uid) => server.deliver(uid, 60));
    await sync("repair");
    server.renumber([1, 2, 20, 30], 60);

    const { newMessages } = await sync("new");

    expect(server.downloadedUids).toEqual([...OLD_UIDS, 20, 30]);
    expect(newMessages).toEqual([]);
    expect((await getMailboxState(accountId, folder.id))?.uidValidity).toBe("1");
  });
});

describe("folders that are complete", () => {
  test("are skipped, and only new mail is downloaded", async () => {
    const { server, sync, checkForMail, countStored } = await setUp();
    OLD_UIDS.forEach((uid) => server.deliver(uid, 400));
    await sync("repair");
    server.downloadedUids.length = 0;

    expect(await checkForMail()).toMatchObject({ skip: true, reason: "no-new-uids" });

    server.deliver(12, 0);
    expect(await checkForMail()).toMatchObject({ newUids: [12], missesOlderMail: false });
    expect(server.downloadedUids).toEqual([12]);
    expect(await countStored()).toBe(OLD_UIDS.length + 1);
  });

  test("are skipped while a move out of them has not reached the server", async () => {
    const { accountId, folder, server, sync, checkForMail } = await setUp();
    OLD_UIDS.forEach((uid) => server.deliver(uid, 400));
    await sync("repair");
    const [moved] = await listFolderMessageUidAndFlagRows(accountId, folder.id);
    await stageMessageMoves({
      accountId,
      messageIds: [moved.id],
      destinationFolderId: `${accountId}:Trash`,
      destinationMailboxPath: "Trash"
    });

    expect(await checkForMail()).toMatchObject({ skip: true, reason: "no-new-uids" });
  });

  test("are skipped when all their mail has left the server", async () => {
    const { server, checkForMail } = await setUp();
    server.deliver(4, 400);
    server.expungeAll();

    expect(await checkForMail()).toMatchObject({ skip: true, reason: "no-new-uids" });
  });
});
