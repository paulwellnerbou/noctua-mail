"use client";

import { createContext, useContext, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import TopicBadge from "@/app/components/mailclient/TopicBadge";
import type { TopicLabel } from "@/lib/assistant/changes";
import type { AssistantMailRow } from "@/lib/assistant/mailTools";
import { topicKey } from "./assistantMessages";
import styles from "./AssistantPanel.module.css";

const MAIL_SCHEME = "mail:";
const TOPIC_SCHEME = "topic:";

type AnswerLinks = {
  /** By `mailKey`, which is also what follows the scheme in a link. */
  mails: Map<string, AssistantMailRow>;
  /** By `topicKey`; null for a name that does not tell which topic is meant. */
  topics: Map<string, TopicLabel | null>;
  /** Names the account behind a mail; "" when there is only one. */
  accountLabel: (accountId: string) => string;
  onOpenMail: (messageId: string, accountId: string) => void;
  onOpenTopic: (topicId: string, accountId: string) => void;
};

const AnswerLinksContext = createContext<AnswerLinks | null>(null);

function TopicLink({ accountId, children }: { accountId: string; children?: ReactNode }) {
  const links = useContext(AnswerLinksContext);
  const topic =
    typeof children === "string" ? links?.topics.get(topicKey(accountId, children)) : undefined;
  if (!links || !topic) return children;
  const label = links.accountLabel(accountId);
  const title = `Show mails with the topic ${topic.name}${label && ` in ${label}`}`;
  return (
    <button
      type="button"
      className={styles.topicLink}
      aria-label={title}
      onClick={() => links.onOpenTopic(topic.id, accountId)}
    >
      <TopicBadge topic={topic} title={title} />
    </button>
  );
}

function AnswerLink({ href = "", children }: { href?: string; children?: ReactNode }) {
  const links = useContext(AnswerLinksContext);
  if (href.startsWith(TOPIC_SCHEME)) {
    return <TopicLink accountId={href.slice(TOPIC_SCHEME.length)}>{children}</TopicLink>;
  }
  if (!href.startsWith(MAIL_SCHEME)) {
    return href === String(children) ? children : <>{children} ({href})</>;
  }
  const mail = links?.mails.get(href.slice(MAIL_SCHEME.length));
  if (!links || !mail?.messageId) return children;
  const { messageId, accountId } = mail;
  const label = links.accountLabel(accountId);
  return (
    <>
      <button
        type="button"
        className={styles.mailLink}
        onClick={() => links.onOpenMail(messageId, accountId)}
        title={`${mail.from}\n${new Date(mail.date).toLocaleString()}\n${mail.folder}`}
      >
        {children}
      </button>
      {label && <span className={styles.accountTag}>{label}</span>}
    </>
  );
}

// Defined once: React replaces the elements of a component whose identity
// changes, and a link replaced between press and release ignores the click.
const COMPONENTS: Components = { img: () => null, a: AnswerLink };
const REMARK_PLUGINS = [remarkGfm];

/**
 * Renders an answer. Mail from strangers influences the text, so it loads
 * nothing and links nowhere except to mails and topics the tools returned: an
 * image or a link could otherwise carry mail content to a third party.
 */
export default function AssistantMarkdown({ text, ...links }: AnswerLinks & { text: string }) {
  return (
    <div className={styles.markdown}>
      <AnswerLinksContext value={links}>
        <ReactMarkdown
          remarkPlugins={REMARK_PLUGINS}
          urlTransform={(url) => url}
          components={COMPONENTS}
        >
          {text}
        </ReactMarkdown>
      </AnswerLinksContext>
    </div>
  );
}
