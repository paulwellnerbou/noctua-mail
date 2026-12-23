import { describe, expect, test } from "bun:test";
import type { AssistantUIMessage } from "@/lib/assistant/chat";
import type { AssistantMailRow } from "@/lib/assistant/mailTools";
import {
  collectMails,
  describeChatError,
  describeEnd,
  describeRunningStep,
  describeSources
} from "./assistantMessages";

const mail = (id: string): AssistantMailRow => ({
  id,
  accountId: "acc-1",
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
  output: { mails: ids.map(mail), accounts: [] }
});

const read = (...ids: string[]): AssistantUIMessage["parts"][number] => ({
  type: "tool-read_mail",
  toolCallId: `read-${ids.join()}`,
  state: "output-available",
  input: { accountId: "acc-1", ids },
  output: { mails: ids.map(mail), omitted: 0 }
});

describe("assistant messages", () => {
  test("collects the mails of all tool results", () => {
    const mails = collectMails([answer([search("a", "b")]), answer([read("c")])]);
    expect([...mails.keys()]).toEqual(["a", "b", "c"]);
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
    expect(describeEnd(answer([search("a")]))).toContain("Stopped before");
  });

  test("takes the message out of a refused request", () => {
    expect(describeChatError(new Error('{"ok":false,"message":"Set it up."}'))).toBe("Set it up.");
    expect(describeChatError(new Error("Rejected"))).toBe("Rejected");
  });
});
