"use client";

import { createContext, useContext, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { AssistantMailRow } from "@/lib/assistant/mailTools";
import styles from "./AssistantPanel.module.css";

const MAIL_SCHEME = "mail:";

type MailLinks = {
  /** By `mailKey`, which is also what follows the scheme in a link. */
  mails: Map<string, AssistantMailRow>;
  /** Names the account behind a mail; "" when there is only one. */
  accountLabel: (accountId: string) => string;
  onOpenMail: (messageId: string, accountId: string) => void;
};

const MailLinksContext = createContext<MailLinks | null>(null);

function AnswerLink({ href = "", children }: { href?: string; children?: ReactNode }) {
  const links = useContext(MailLinksContext);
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
 * nothing and links nowhere except to mails the tools returned: an image or a
 * link could otherwise carry mail content to a third party.
 */
export default function AssistantMarkdown({ text, ...links }: MailLinks & { text: string }) {
  return (
    <div className={styles.markdown}>
      <MailLinksContext value={links}>
        <ReactMarkdown
          remarkPlugins={REMARK_PLUGINS}
          urlTransform={(url) => url}
          components={COMPONENTS}
        >
          {text}
        </ReactMarkdown>
      </MailLinksContext>
    </div>
  );
}
