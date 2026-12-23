import { describe, expect, test } from "bun:test";
import type { AssistantUIMessage } from "@/lib/assistant/chat";
import type { AssistantMailRow } from "@/lib/assistant/mailTools";
import {
  collectMails,
  collectTopics,
  describeChatError,
  describeEnd,
  describeRunningStep,
  describeSources
} from "./assistantMessages";

const mail = (id: string, accountId = "acc-1"): AssistantMailRow => ({
  id,
  accountId,
  messageId: `<${id}@example.test>`,
  threadId: id,
  folder: "Inbox",
  date: "2026-12-01T08:00:00.000Z",
  from: "sender@example.test",
  to: "owner@example.test",
  subject: id
});

const answer = (
  parts: AssistantUIMessage["parts"],
  metadata?: AssistantUIMessage["metadata"]
): AssistantUIMessage => ({ id: "answer", role: "assistant", parts, metadata });

const search = (...ids: string[]): AssistantUIMessage["parts"][number] => ({
  type: "tool-search_mail",
  toolCallId: `search-${ids.join()}`,
  state: "output-available",
  input: {},
  output: { mails: ids.map((id) => mail(id)), accounts: [] }
});

const read = (...ids: string[]): AssistantUIMessage["parts"][number] => ({
  type: "tool-read_mail",
  toolCallId: `read-${ids.join()}`,
  state: "output-available",
  input: { accountId: "acc-1", ids },
  output: { mails: ids.map((id) => mail(id)), omitted: 0 }
});

describe("assistant messages", () => {
  test("collects the mails of all tool results", () => {
    const mails = collectMails([answer([search("a", "b")]), answer([read("c")])]);
    expect([...mails.keys()]).toEqual(["acc-1/a", "acc-1/b", "acc-1/c"]);
  });

  test("keeps the copies of one mail in several accounts apart", () => {
    const part = search("a");
    if (part.type !== "tool-search_mail" || part.state !== "output-available") throw new Error();
    part.output.mails.push(mail("a", "acc-2"));
    const mails = collectMails([answer([part])]);
    expect(mails.get("acc-1/a")?.accountId).toBe("acc-1");
    expect(mails.get("acc-2/a")?.accountId).toBe("acc-2");
  });

  test("collects the topics of all tool results by account and name", () => {
    const topic = (id: string, name: string) => ({ id, name, color: null });
    const mails = [
      { ...mail("a"), topics: [topic("t1", "Travel"), topic("t4", "Work")] },
      { ...mail("c"), topics: [topic("t5", "work"), topic("t4", "Work")] },
      { ...mail("b", "acc-2"), suggestedTopics: [topic("t2", "Travel")] }
    ];
    const topics = collectTopics([
      answer([
        {
          type: "tool-search_mail",
          toolCallId: "s",
          state: "output-available",
          input: {},
          output: { mails, accounts: [] }
        },
        {
          type: "tool-list_topics",
          toolCallId: "l",
          state: "output-available",
          input: {},
          output: { accounts: [{ accountId: "acc-1", topics: [topic("t1", "Travel"), topic("t3", "Bills")] }] }
        }
      ])
    ]);
    expect([...topics].map(([key, found]) => [key, found && found.id])).toEqual([
      ["acc-1/travel", "t1"],
      ["acc-1/work", null],
      ["acc-2/travel", "t2"],
      ["acc-1/bills", "t3"]
    ]);
  });

  test("counts each mail once in the sources", () => {
    expect(describeSources(answer([search("a", "b"), search("b"), read("a")]))).toBe(
      "Looked at 2 mails, read 1 in full"
    );
    expect(describeSources(answer([read("a")]))).toBe("Read 1 in full");
    expect(describeSources(answer([{ type: "text", text: "Hi" }]))).toBe("");
  });

  test("names the running step until text arrives", () => {
    expect(describeRunningStep(undefined)).toBe("Thinking…");
    expect(
      describeRunningStep(
        answer([
          { type: "tool-search_mail", toolCallId: "1", state: "input-available", input: {} }
        ])
      )
    ).toBe("Searching your mail…");
    expect(describeRunningStep(answer([{ type: "text", text: "Two" }]))).toBe("");
  });

  test("explains answers that ended early", () => {
    const text = { type: "text" as const, text: "Partly" };
    expect(describeEnd(answer([text]))).toBe("");
    expect(describeEnd(answer([text], { endedBy: "length" }))).toContain("cut off");
    expect(describeEnd(answer([text], { endedBy: "timeout" }))).toContain("too long");
    expect(describeEnd(answer([search("a")]))).toContain("Stopped before");
  });

  test("takes the message out of a refused request", () => {
    expect(describeChatError(new Error('{"ok":false,"message":"Set it up."}'))).toBe("Set it up.");
    expect(describeChatError(new Error("Rejected"))).toBe("Rejected");
  });
});
