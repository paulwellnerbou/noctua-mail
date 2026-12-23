import type { Topic } from "@/lib/data";
import { hasDoneFlag, hasMessageFlag, hasTodoFlag } from "@/lib/messageFlags";

export const MAIL_CHANGE_ACTIONS = [
  "move",
  "add_topic",
  "remove_topic",
  "mark_read",
  "mark_unread",
  "flag",
  "unflag",
  "mark_todo",
  "mark_done",
  "clear_todo"
] as const;

export type MailChangeAction = (typeof MAIL_CHANGE_ACTIONS)[number];

/** One change to one mail. Undoing a change is another change. */
export type MailChange = {
  accountId: string;
  mailId: string;
  action: MailChangeAction;
  /** The folder id of a move, the topic id of a topic change. */
  target?: string;
};

/** What the app needs to show a topic as its badge. */
export type TopicLabel = Pick<Topic, "id" | "name" | "shortName" | "color">;

export const toTopicLabel = ({ id, name, shortName, color }: Topic): TopicLabel => ({
  id,
  name,
  shortName,
  color
});

export type ProposedChange = {
  change: MailChange;
  mail: {
    messageId?: string;
    subject: string;
    from: string;
    folder: string;
    /** The topics the mail had when the change was proposed. */
    topics: TopicLabel[];
  };
  /** The name behind `change.target`. */
  targetName?: string;
  /** Set when `change.target` is a topic. */
  targetTopic?: TopicLabel;
  /** Missing while the user has not decided. */
  status?: "done" | "failed" | "skipped" | "undone";
  error?: string;
  undo?: MailChange;
};

export type ProposeChangesOutput = {
  changes: ProposedChange[];
  /** How many requested changes were left out because the mail is already that way. */
  unchanged: number;
};

export type MailChangeResult = {
  status: "done" | "unchanged" | "failed";
  error?: string;
  undo?: MailChange;
};

/** What changed in an account, for the views that show its mail. */
export type MailUpdates = {
  accountId: string;
  movedIds: string[];
  flagsByMailId: Record<string, string[]>;
  topicsByThreadId: Record<string, Topic[]>;
};

export type ApplyChangesResponse = { results: MailChangeResult[]; updates: MailUpdates[] };

export type MailState = { folderId: string; flags: string[]; topicIds: string[] };

export const isTopicChange = ({ action }: Pick<MailChange, "action">) =>
  action === "add_topic" || action === "remove_topic";

/** The property a change sets. Two changes to the same one would contradict each other. */
export function changedProperty({ action, target }: Pick<MailChange, "action" | "target">) {
  if (action === "move") return "folder";
  if (action === "add_topic" || action === "remove_topic") return `topic:${target}`;
  if (action === "mark_read" || action === "mark_unread") return "read";
  if (action === "flag" || action === "unflag") return "flagged";
  return "todo";
}

function describeProperty(change: MailChange, state: MailState): Pick<MailChange, "action" | "target"> {
  const { target } = change;
  switch (changedProperty(change)) {
    case "folder":
      return { action: "move", target: state.folderId };
    case "read":
      return { action: hasMessageFlag(state.flags, "\\Seen") ? "mark_read" : "mark_unread" };
    case "flagged":
      return { action: hasMessageFlag(state.flags, "\\Flagged") ? "flag" : "unflag" };
    case "todo":
      if (hasTodoFlag(state.flags)) return { action: "mark_todo" };
      return { action: hasDoneFlag(state.flags) ? "mark_done" : "clear_todo" };
    default:
      return {
        action: target && state.topicIds.includes(target) ? "add_topic" : "remove_topic",
        target
      };
  }
}

/** The change that leads back to `before`, or null if the mail is already as `change` wants it. */
export function getUndo(change: MailChange, before: MailState): MailChange | null {
  const current = describeProperty(change, before);
  if (current.action === change.action && current.target === change.target) return null;
  return { accountId: change.accountId, mailId: change.mailId, ...current };
}
