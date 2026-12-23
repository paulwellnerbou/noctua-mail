import { isToolUIPart } from "ai";
import type { AssistantUIMessage } from "@/lib/assistant/chat";
import type { ProposeChangesOutput } from "@/lib/assistant/changes";
import type { AssistantMailRow } from "@/lib/assistant/mailTools";
import { isDecided } from "./mailChangeGroups";

type AssistantPart = AssistantUIMessage["parts"][number];

const RUNNING_LABELS: Partial<Record<AssistantPart["type"], string>> = {
  "tool-list_folders": "Looking at your folders…",
  "tool-list_topics": "Looking at your topics…",
  "tool-search_mail": "Searching your mail…",
  "tool-read_mail": "Reading mails…",
  "tool-propose_changes": "Preparing the changes…"
};

/** Names a mail in answers. The same mail can be in several accounts under one id. */
export const mailKey = (accountId: string, id: string) => `${accountId}/${id}`;

/** The mails the tools returned, by `mailKey`. Only these can be opened from an answer. */
export function collectMails(messages: AssistantUIMessage[]) {
  const mails = new Map<string, AssistantMailRow>();
  for (const part of messages.flatMap((message) => message.parts)) {
    if (part.type !== "tool-search_mail" && part.type !== "tool-read_mail") continue;
    if (part.state !== "output-available") continue;
    part.output.mails.forEach((mail) => mails.set(mailKey(mail.accountId, mail.id), mail));
  }
  return mails;
}

/** The changes a part proposes, if it is a proposal with something to change. */
export function getProposal(part: AssistantPart): ProposeChangesOutput | null {
  if (part.type !== "tool-propose_changes" || part.state !== "output-available") return null;
  return part.output.changes.length > 0 ? part.output : null;
}

/**
 * What to keep of a failed answer when the user tries again: up to its last tool
 * result, from where the assistant can go on. Null if the answer can be replaced
 * as a whole, because the user has not used a card in it.
 */
export function keepUsedCards(answer: AssistantUIMessage | undefined): AssistantUIMessage | null {
  const usedCard = answer?.parts.some((part) => {
    const proposal = getProposal(part);
    return proposal && isDecided(proposal);
  });
  if (!answer || !usedCard) return null;
  const lastResult = answer.parts
    .map(
      (part) =>
        isToolUIPart(part) && (part.state === "output-available" || part.state === "output-error")
    )
    .lastIndexOf(true);
  return { ...answer, parts: answer.parts.slice(0, lastResult + 1) };
}

/** What the assistant is doing right now, for the time before text arrives. */
export function describeRunningStep(message: AssistantUIMessage | undefined): string {
  const last = message?.role === "assistant" ? message.parts.at(-1) : undefined;
  if (last?.type === "text" && last.text) return "";
  return (last && RUNNING_LABELS[last.type]) || "Thinking…";
}

const count = (value: number, noun: string) => `${value} ${noun}${value === 1 ? "" : "s"}`;

/** How much mail an answer is based on, or "" when it used none. */
export function describeSources(message: AssistantUIMessage): string {
  const idsOf = (type: "tool-search_mail" | "tool-read_mail") =>
    collectMails([{ ...message, parts: message.parts.filter((part) => part.type === type) }]).size;
  const listed = idsOf("tool-search_mail");
  const read = idsOf("tool-read_mail");
  return [listed && `Looked at ${count(listed, "mail")}`, read && `read ${read} in full`]
    .filter(Boolean)
    .join(", ")
    .replace(/^read/, "Read");
}

const END_NOTES = {
  limit: "The assistant stopped after many steps. Ask it to continue if something is missing.",
  length: "The answer was cut off because it became too long.",
  refusal: "The AI provider declined to answer this question.",
  timeout: "The answer was cut off because it took too long."
};

/** Why a finished answer may be incomplete, or "". */
export function describeEnd(message: AssistantUIMessage): string {
  if (message.metadata?.endedBy) return END_NOTES[message.metadata.endedBy];
  const hasAnswer = message.parts.some(
    (part) => (part.type === "text" && part.text) || getProposal(part)
  );
  return hasAnswer ? "" : "Stopped before there was an answer.";
}

/** The chat reports a refused request with the raw response body as message. */
export function describeChatError(error: Error): string {
  try {
    const body = JSON.parse(error.message) as { message?: unknown };
    if (typeof body.message === "string") return body.message;
  } catch {
    // Not a JSON body: the message is already meant for people.
  }
  return error.message;
}
