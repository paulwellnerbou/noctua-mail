import { randomUUID } from "crypto";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, test } from "bun:test";
import type { ImapFlow } from "imapflow";
import "./testDbHarness";
import type { Account, Folder } from "./data";
import {
  getCalendarEventByUid,
  getFolders,
  getMailboxState,
  listFolderMessageUidAndFlagRows,
  saveFoldersForAccount,
  saveMailboxState,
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

type RemoteMessage = { uid: number; date: Date; inviteUid?: string };

/** Whether an IMAP UID set such as "3,7:9,12:*" contains the UID. */
function isInUidSet(uidSet: string, uid: number) {
  return uidSet.split(",").some((part) => {
    const [first, last = first] = part.split(":");
    return uid >= Number(first) && (last === "*" || uid <= Number(last));
  });
}

const messageIdOf = (message: RemoteMessage, accountId: string) =>
  `<${accountId}-${message.uid}@example.test>`;

function buildInvite(uid: string) {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "METHOD:REQUEST",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    "DTSTAMP:20300101T000000Z",
    "DTSTART:20400101T100000Z",
    "DTEND:20400101T110000Z",
    "SUMMARY:Synthetic event",
    "END:VEVENT",
    "END:VCALENDAR"
  ].join("\r\n");
}

function buildSource(message: RemoteMessage, accountId: string, recipient: string) {
  const content = message.inviteUid
    ? ["Content-Type: text/calendar; name=invite.ics", "", buildInvite(message.inviteUid)]
    : ["", "Synthetic body"];
  return [
    "From: sender@example.test",
    `To: ${recipient}`,
    `Subject: Synthetic ${message.uid}`,
    `Message-ID: ${messageIdOf(message, accountId)}`,
    `Date: ${message.date.toUTCString()}`,
    ...content
  ].join("\r\n");
}

/** One mailbox on a mail server, reached through the connection the pool holds. */
class FakeMailServer {
  readonly path = "Archive";
  readonly downloadedUids: number[] = [];
  readonly highestModSeq = "700";
  uidNext = 1;
  private messages: RemoteMessage[] = [];

  constructor(private readonly account: Account) {
    this.poolConnection();
  }

  deliver(uid: number, ageInDays: number, inviteUid?: string) {
    this.messages.push({ uid, date: new Date(Date.now() - ageInDays * DAY_MS), inviteUid });
    this.uidNext = Math.max(this.uidNext, uid + 1);
  }

  expungeAll() {
    this.messages = [];
  }

  private poolConnection() {
    const read = (message: RemoteMessage, query: { source?: boolean }) => {
      if (query.source) this.downloadedUids.push(message.uid);
      return {
        uid: message.uid,
        flags: new Set(["\\Seen"]),
        internalDate: message.date,
        envelope: { messageId: messageIdOf(message, this.account.id), date: message.date },
        bodyStructure: message.inviteUid
          ? { part: "1", type: "text/calendar", parameters: { name: "invite.ics" } }
          : { part: "1", type: "text/plain" },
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
      uidValidity: BigInt(1),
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
        uidValidity: BigInt(1)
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
      download: async (uid: string) => {
        const inviteUid = this.messages.find((item) => item.uid === Number(uid))?.inviteUid;
        return { content: inviteUid ? [Buffer.from(buildInvite(inviteUid))] : [] };
      },
      // A sync logs out when it is done; the next one finds a connection again.
      logout: async () => this.poolConnection()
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

  const sync = (mode: "new" | "recent" | "repair", nextPart?: Partial<SyncPayload>) =>
    runSyncOperation({ accountId, folderId: folder.id, mode, ...nextPart });
  const countStored = async () =>
    (await getFolders(accountId)).find((item) => item.id === folder.id)?.count;
  /** What "Sync" in the app and the `check_new_mail` tool do. */
  const checkForMail = async () => {
    const [decision] = await planImapNewSyncFolders(account, [folder.id]);
    const newMail = decision.skip ? undefined : (await sync("new")).newMessages;
    if (decision.missesOlderMail) await sync("repair");
    return { ...decision, newUids: (newMail ?? []).map(({ uid }) => uid) };
  };
  return { accountId, folder, server, sync, countStored, checkForMail };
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

describe("old invites in a repair", () => {
  test("reach the calendar only if they are new in the folder", async () => {
    const { accountId, server, sync } = await setUp();
    server.deliver(3, 60, "known-event@example.test");
    server.deliver(12, 2);
    await sync("recent");
    server.deliver(13, 60, "new-event@example.test");

    await sync("repair");

    expect(await getCalendarEventByUid(accountId, "new-event@example.test")).not.toBeNull();
    expect(await getCalendarEventByUid(accountId, "known-event@example.test")).toBeNull();
  });

  test("stay out of the calendar in a folder that was never synced", async () => {
    const { accountId, server, sync } = await setUp();
    server.deliver(3, 60, "known-event@example.test");

    await sync("repair");

    expect(await getCalendarEventByUid(accountId, "known-event@example.test")).toBeNull();
  });
});

describe("a repair in several parts", () => {
  test("still knows in a later part which mail is new", async () => {
    const { accountId, server, sync } = await setUp();
    const half = MAX_REPAIR_BACKFILL_UIDS / 2;
    const known = half + 1;
    for (let uid = 1; uid < known; uid += 1) server.deliver(uid, 400);
    server.deliver(known, 2);
    await sync("recent");
    server.deliver(known + 1, 60, "new-event@example.test");
    for (let uid = known + 2; uid <= known + 1 + half; uid += 1) server.deliver(uid, 60);

    const { continueAfterUid, newMailAfterUid } = await sync("repair");
    expect(await getCalendarEventByUid(accountId, "new-event@example.test")).toBeNull();
    await sync("repair", { backfillAfterUid: continueAfterUid, newMailAfterUid });

    expect(await getCalendarEventByUid(accountId, "new-event@example.test")).not.toBeNull();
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
