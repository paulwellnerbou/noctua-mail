import { randomUUID } from "crypto";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, test } from "bun:test";
import type { ImapFlow } from "imapflow";
import "./testDbHarness";
import type { Account, Folder } from "./data";
import {
  getCalendarEventByUid,
  getFolders,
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
import { runSyncOperation } from "./syncOperation";

const DAY_MS = 1000 * 60 * 60 * 24;
const OLD_UIDS = [3, 5, 9];

type RemoteMessage = { uid: number; date: Date; inviteUid?: string };

function buildInvite(inviteUid: string) {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "METHOD:REQUEST",
    "BEGIN:VEVENT",
    `UID:${inviteUid}`,
    "DTSTAMP:20300101T000000Z",
    "DTSTART:20300105T100000Z",
    "DTEND:20300105T110000Z",
    "SUMMARY:Synthetic meeting",
    "ORGANIZER:mailto:sender@example.test",
    "END:VEVENT",
    "END:VCALENDAR"
  ].join("\r\n");
}

const INVITE_BODY_STRUCTURE = {
  type: "multipart/mixed",
  childNodes: [
    { part: "1", type: "text/plain" },
    {
      part: "2",
      type: "text/calendar",
      disposition: "attachment",
      dispositionParameters: { filename: "invite.ics" }
    }
  ]
};

/** Whether an IMAP UID set such as "3,7:9,12:*" contains the UID. */
function isInUidSet(uidSet: string, uid: number) {
  return uidSet.split(",").some((part) => {
    const [first, last = first] = part.split(":");
    return uid >= Number(first) && (last === "*" || uid <= Number(last));
  });
}

function buildSource(message: RemoteMessage, accountId: string, recipient: string) {
  const headers = [
    "From: sender@example.test",
    `To: ${recipient}`,
    `Subject: Synthetic ${message.uid}`,
    `Message-ID: <${accountId}-${message.uid}@example.test>`,
    `Date: ${message.date.toUTCString()}`
  ];
  if (!message.inviteUid) return [...headers, "", "Synthetic body"].join("\r\n");
  return [
    ...headers,
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="part"',
    "",
    "--part",
    "Content-Type: text/plain",
    "",
    "Synthetic body",
    "--part",
    'Content-Type: text/calendar; method=REQUEST; name="invite.ics"',
    'Content-Disposition: attachment; filename="invite.ics"',
    "",
    buildInvite(message.inviteUid),
    "--part--"
  ].join("\r\n");
}

/** One mailbox on a mail server, reached through the connection the pool holds. */
class FakeMailServer {
  readonly path = "Archive";
  readonly downloadedUids: number[] = [];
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
        bodyStructure: message.inviteUid ? INVITE_BODY_STRUCTURE : undefined,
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
      uidValidity: BigInt(1)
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
        return inviteUid ? { content: [Buffer.from(buildInvite(inviteUid))] } : {};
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

  const sync = (mode: "new" | "recent" | "repair") =>
    runSyncOperation({ accountId, folderId: folder.id, mode });
  const countStored = async () =>
    (await getFolders(accountId)).find((item) => item.id === folder.id)?.count;
  /** What "Sync" in the app and the `check_new_mail` tool do. */
  const checkForMail = async () => {
    const [decision] = await planImapNewSyncFolders(account, [folder.id]);
    if (!decision.skip) await sync(decision.mode);
    return decision;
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

describe("calendar invites in older mail", () => {
  test("only recent invites reach the calendar", async () => {
    const { accountId, server, checkForMail } = await setUp();
    server.deliver(3, 60, "outdated");
    server.deliver(12, 2, "current");

    await checkForMail();

    expect(await getCalendarEventByUid(accountId, "outdated")).toBeNull();
    expect(await getCalendarEventByUid(accountId, "current")).not.toBeNull();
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
    expect(await checkForMail()).toMatchObject({ skip: false, mode: "new" });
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
