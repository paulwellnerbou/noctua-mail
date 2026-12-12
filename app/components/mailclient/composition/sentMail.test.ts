import { describe, expect, it } from "bun:test";
import { getSentMailNotices, syncSentMail, type SentMail } from "./sentMail";

const sentMail: SentMail = {
  subject: " Quarterly report ",
  sentFolderId: "folder-sent",
  sentMessageUid: 7,
  inviteWarning: null
};

async function syncCalls(mail: SentMail) {
  const calls: unknown[][] = [];
  await syncSentMail("acc-test", mail, (...call) => calls.push(call));
  return calls;
}

describe("finishing a sent mail", () => {
  it("fetches the sent mail by its UID", async () => {
    const calls = await syncCalls(sentMail);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject(["folder-sent", false, "new", { backfillUids: [7] }]);
  });

  it("syncs nothing without a Sent folder", async () => {
    expect(await syncCalls({ ...sentMail, sentFolderId: null })).toEqual([]);
  });

  it("reports the mail and a warning about its invitation", () => {
    expect(getSentMailNotices(sentMail)).toEqual([
      { type: "success", title: "Email sent.", description: "Quarterly report" }
    ]);
    expect(
      getSentMailNotices({ ...sentMail, subject: "", inviteWarning: "Not saved" })
    ).toEqual([
      { type: "success", title: "Email sent.", description: undefined },
      { type: "warning", title: "Invitation email sent", description: "Not saved" }
    ]);
  });
});
