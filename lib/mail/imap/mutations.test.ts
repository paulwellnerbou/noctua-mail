import { EventEmitter } from "node:events";
import { afterEach, describe, expect, test } from "bun:test";
import type { ImapFlow } from "imapflow";
import type { Account } from "@/lib/data";
import { __resetImapConnectionPoolForTests, releasePooledImapClient } from "./connectionPool";
import { moveImapMessages, updateImapFlagsBulk } from "./mutations";

const connection = {
  host: "imap.example.test",
  port: 993,
  secure: true,
  user: "owner@example.test",
  password: "synthetic"
};
const account: Account = {
  id: "acc-imap-mutations",
  name: "Test",
  email: "owner@example.test",
  avatar: "",
  imap: connection,
  smtp: connection
};

/** Leaves an open connection in the pool, which the next operation then uses. */
function poolConnection(
  answers: Partial<Pick<ImapFlow, "messageMove" | "messageFlagsAdd" | "messageFlagsRemove">>
) {
  const client = Object.assign(new EventEmitter(), {
    usable: true,
    mailboxOpen: async () => ({}),
    ...answers
  });
  releasePooledImapClient(account, client as unknown as ImapFlow, { accountId: account.id });
}

afterEach(() => __resetImapConnectionPoolForTests());

describe("moveImapMessages", () => {
  test("returns the new UIDs, or null where the server does not tell", async () => {
    poolConnection({
      messageMove: async () => ({
        path: "INBOX",
        destination: "Archive",
        uidMap: new Map([[7, 42]])
      })
    });
    expect(await moveImapMessages(account, "INBOX", [7, 8], "Archive")).toEqual(
      new Map([
        [7, 42],
        [8, null]
      ])
    );
  });

  test("fails when the server refuses the move", async () => {
    poolConnection({ messageMove: async () => false });
    await expect(moveImapMessages(account, "INBOX", [7], "Archive")).rejects.toThrow("refused");
  });
});

describe("updateImapFlagsBulk", () => {
  test("tells whether the server accepted the change", async () => {
    poolConnection({ messageFlagsAdd: async () => false, messageFlagsRemove: async () => true });
    const targets = [{ mailboxPath: "INBOX", uid: 7 }];
    expect(await updateImapFlagsBulk(account, targets, "\\Seen", true)).toBe(false);
    expect(await updateImapFlagsBulk(account, targets, "\\Seen", false)).toBe(true);
  });
});
