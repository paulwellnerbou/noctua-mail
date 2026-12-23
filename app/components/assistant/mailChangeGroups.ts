import type {
  MailChange,
  MailChangeAction,
  MailChangeResult,
  ProposeChangesOutput,
  ProposedChange
} from "@/lib/assistant/changes";

const LABELS: Record<MailChangeAction, string> = {
  move: "Move to",
  add_topic: "Add topic",
  remove_topic: "Remove topic",
  mark_read: "Mark as read",
  mark_unread: "Mark as unread",
  flag: "Flag",
  unflag: "Remove flag",
  mark_todo: "Mark as to-do",
  mark_done: "Mark as done",
  clear_todo: "Clear to-do"
};

export type ChangeGroup = {
  key: string;
  label: string;
  accountId: string;
  /** Positions in the proposal. */
  indexes: number[];
};

/** Puts the changes that do the same in one account together, in the order of the proposal. */
export function groupChanges(changes: ProposedChange[]): ChangeGroup[] {
  const groups = new Map<string, ChangeGroup>();
  changes.forEach(({ change: { accountId, action, target }, targetName }, index) => {
    const key = JSON.stringify([accountId, action, target]);
    const group = groups.get(key) ?? {
      key,
      label: [LABELS[action], targetName].filter(Boolean).join(" "),
      accountId,
      indexes: []
    };
    group.indexes.push(index);
    groups.set(key, group);
  });
  return [...groups.values()];
}

export const isDecided = ({ changes }: ProposeChangesOutput) =>
  changes.some((entry) => entry.status);

/** The changes the undo button takes back, by position. */
export function listUndoable({ changes }: ProposeChangesOutput): Array<[number, MailChange]> {
  return changes.flatMap(({ status, undo }, index) =>
    status === "done" && undo ? [[index, undo] satisfies [number, MailChange]] : []
  );
}

export function recordApplied(
  proposal: ProposeChangesOutput,
  results: Map<number, MailChangeResult>
): ProposeChangesOutput {
  return {
    ...proposal,
    changes: proposal.changes.map((entry, index) => {
      const result = results.get(index);
      if (!result) return { ...entry, status: "skipped" };
      if (result.status === "failed") return { ...entry, status: "failed", error: result.error };
      return { ...entry, status: "done", undo: result.undo };
    })
  };
}

export function recordUndone(
  proposal: ProposeChangesOutput,
  results: Map<number, MailChangeResult>
): ProposeChangesOutput {
  return {
    ...proposal,
    changes: proposal.changes.map((entry, index) => {
      const result = results.get(index);
      if (!result) return entry;
      if (result.status === "failed") return { ...entry, error: result.error };
      return { ...entry, status: "undone", undo: undefined, error: undefined };
    })
  };
}

/** What became of a card, for example "3 changes made, 1 failed". */
export function describeOutcome({ changes }: ProposeChangesOutput): string {
  const count = (status: ProposedChange["status"]) =>
    changes.filter((entry) => entry.status === status).length;
  const [done, undone, failed] = [count("done"), count("undone"), count("failed")];
  const parts = [
    done && `${done} ${done === 1 ? "change" : "changes"} made`,
    undone && `${undone} undone`,
    failed && `${failed} failed`
  ].filter(Boolean);
  return parts.join(", ");
}
