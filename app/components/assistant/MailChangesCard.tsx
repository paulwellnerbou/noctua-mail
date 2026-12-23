"use client";

import { useId, useState, type CSSProperties } from "react";
import { Button, Checkbox, Flex, Text } from "@radix-ui/themes";
import { Check, Minus, Undo2, X } from "lucide-react";
import TopicBadge from "@/app/components/mailclient/TopicBadge";
import type {
  ApplyChangesResponse,
  MailChange,
  MailChangeResult,
  MailUpdates,
  ProposeChangesOutput,
  ProposedChange
} from "@/lib/assistant/changes";
import { ASSISTANT_CHANGES_PATH } from "@/lib/assistant/providers";
import { topicColorToCssVar } from "@/lib/data";
import ChangeGroupHeading from "./ChangeGroupHeading";
import {
  describeOutcome,
  groupChanges,
  isDecided,
  listUndoable,
  recordApplied,
  recordUndone
} from "./mailChangeGroups";
import type { ApiFetch } from "./useAssistantSettings";
import styles from "./AssistantPanel.module.css";

const STATUS_ICONS = {
  done: <Check size={13} color="var(--green-11)" aria-label="Done" />,
  failed: <X size={13} color="var(--red-11)" aria-label="Failed" />,
  skipped: <Minus size={13} color="var(--gray-9)" aria-label="Left out" />,
  undone: <Undo2 size={13} color="var(--gray-9)" aria-label="Undone" />
};

type Props = {
  proposal: ProposeChangesOutput;
  /** While the answer is still being written. */
  disabled: boolean;
  apiFetch: ApiFetch;
  accountLabel: (accountId: string) => string;
  onOpenMail: (messageId: string, accountId: string) => void;
  onBusyChange: (busy: boolean) => void;
  /** Receives the Message-IDs of mails that are about to be moved, by an undo too. */
  onBeforeMove: (messageIds: string[]) => void;
  /** Receives the proposal with what became of each change. */
  onRecorded: (proposal: ProposeChangesOutput) => void;
  onMailChanged: (updates: MailUpdates[]) => void;
};

/** Changes the assistant proposes. They are made only when the user applies them here. */
export default function MailChangesCard({
  proposal,
  disabled,
  apiFetch,
  accountLabel,
  onOpenMail,
  onBusyChange,
  onBeforeMove,
  onRecorded,
  onMailChanged
}: Props) {
  const cardId = useId();
  const [excluded, setExcluded] = useState<ReadonlySet<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const { changes } = proposal;
  const decided = isDecided(proposal);
  const undoable = listUndoable(proposal);
  const selected = changes.flatMap(({ change }, index) =>
    excluded.has(index) ? [] : [[index, change] satisfies [number, MailChange]]
  );

  const setIncluded = (indexes: number[], included: boolean) =>
    setExcluded((previous) => {
      const next = new Set(previous);
      indexes.forEach((index) => (included ? next.delete(index) : next.add(index)));
      return next;
    });

  const send = async (
    entries: Array<[number, MailChange]>,
    record: typeof recordApplied | typeof recordUndone
  ) => {
    setBusy(true);
    onBusyChange(true);
    setError("");
    onBeforeMove(
      entries.flatMap(([index, { action }]) => {
        const messageId = changes[index]?.mail.messageId;
        return action === "move" && messageId ? [messageId] : [];
      })
    );
    try {
      const response = await apiFetch(ASSISTANT_CHANGES_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ changes: entries.map(([, change]) => change) })
      });
      const body = (await response.json()) as ApplyChangesResponse & { message?: string };
      if (!response.ok) {
        setError(body.message ?? `Request failed (${response.status})`);
        return;
      }
      const { results, updates } = body;
      onRecorded(
        record(
          proposal,
          new Map(
            entries.map(([index], position): [number, MailChangeResult] => [
              index,
              results[position]!
            ])
          )
        )
      );
      onMailChanged(updates);
    } catch {
      setError("The server did not answer. Some changes may have been made.");
    } finally {
      setBusy(false);
      onBusyChange(false);
    }
  };

  const renderChange = ({ change, mail, status, error: changeError }: ProposedChange, index: number) => {
    const subject = mail.subject || "(no subject)";
    const { messageId } = mail;
    return (
      <li key={index} className={styles.change}>
        <span className={styles.changeState}>
          {status ? (
            STATUS_ICONS[status]
          ) : (
            <Checkbox
              size="1"
              aria-label={`Include ${subject}`}
              checked={!excluded.has(index)}
              disabled={busy || decided}
              onCheckedChange={(checked) => setIncluded([index], checked === true)}
            />
          )}
        </span>
        <div className={styles.changeMail}>
          {messageId ? (
            <button
              type="button"
              className={`${styles.mailLink} ${styles.changeText}`}
              title={subject}
              onClick={() => onOpenMail(messageId, change.accountId)}
            >
              {subject}
            </button>
          ) : (
            <span className={styles.changeText}>{subject}</span>
          )}
          <div className={styles.changeSource}>
            <span className={styles.changeText}>
              {mail.from} · {mail.folder}
            </span>
            {mail.topics
              .filter((topic) => topic.id !== change.target)
              .map((topic) => (
                <TopicBadge key={topic.id} topic={topic} preferShortName />
              ))}
          </div>
          {changeError && (
            <Text as="p" size="1" color="red">
              {changeError}
            </Text>
          )}
        </div>
      </li>
    );
  };

  return (
    <section className={styles.changes} aria-label="Proposed changes">
      {groupChanges(changes).map((group) => {
        const { key, accountId, indexes, targetTopic } = group;
        const included = indexes.filter((index) => !excluded.has(index)).length;
        const account = accountLabel(accountId);
        const headingId = `${cardId}-${indexes[0]}`;
        return (
          <div key={key} role="group" aria-labelledby={headingId}>
            <div className={styles.changeGroup}>
              {!decided && (
                <span className={styles.changeGroupCheckbox}>
                  <Checkbox
                    size="1"
                    id={`${headingId}-all`}
                    aria-label="Include all:"
                    aria-labelledby={`${headingId}-all ${headingId}`}
                    checked={included === indexes.length || (included > 0 && "indeterminate")}
                    disabled={busy}
                    onCheckedChange={(checked) => setIncluded(indexes, checked === true)}
                  />
                </span>
              )}
              <div className={styles.changeHeading}>
                <span id={headingId} className={styles.changeAction}>
                  <ChangeGroupHeading group={group} />
                </span>
                {account && <span className={styles.accountTag}>{account}</span>}
              </div>
              <span className={styles.changeCount}>
                {indexes.length} {indexes.length === 1 ? "mail" : "mails"}
              </span>
            </div>
            <ul
              className={styles.changeList}
              style={
                targetTopic &&
                ({ "--group-color": topicColorToCssVar(targetTopic.color) } as CSSProperties)
              }
            >
              {indexes.map((index) => renderChange(changes[index]!, index))}
            </ul>
          </div>
        );
      })}
      <Flex align="center" gap="2" wrap="wrap">
        {!decided && (
          <Button
            size="1"
            loading={busy}
            disabled={disabled || selected.length === 0}
            onClick={() => void send(selected, recordApplied)}
          >
            Apply {selected.length} {selected.length === 1 ? "change" : "changes"}
          </Button>
        )}
        {decided && (
          <Text size="1" color="gray" role="status">
            {describeOutcome(proposal)}
          </Text>
        )}
        {undoable.length > 0 && (
          <Button
            size="1"
            variant="soft"
            color="gray"
            loading={busy}
            disabled={disabled}
            onClick={() => void send(undoable, recordUndone)}
          >
            Undo
          </Button>
        )}
      </Flex>
      {error && (
        <Text as="p" size="1" color="red" role="alert">
          {error}
        </Text>
      )}
    </section>
  );
}
