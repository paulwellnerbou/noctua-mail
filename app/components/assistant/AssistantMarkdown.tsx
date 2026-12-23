"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { AssistantMailRow } from "@/lib/assistant/mailTools";
import styles from "./AssistantPanel.module.css";

const MAIL_SCHEME = "mail:";

type Props = {
  text: string;
  mails: Map<string, AssistantMailRow>;
  /** Names the account behind a mail; "" when there is only one. */
  accountLabel: (accountId: string) => string;
  onOpenMail: (messageId: string, accountId: string) => void;
};

/**
 * Renders an answer. Mail from strangers influences the text, so it loads
 * nothing and links nowhere except to mails the tools returned: an image or a
 * link could otherwise carry mail content to a third party.
 */
export default function AssistantMarkdown({ text, mails, accountLabel, onOpenMail }: Props) {
  return (
    <div className={styles.markdown}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url) => url}
        components={{
          img: () => null,
          a: ({ href = "", children }) => {
            if (!href.startsWith(MAIL_SCHEME)) {
              return href === String(children) ? children : <>{children} ({href})</>;
            }
            const mail = mails.get(href.slice(MAIL_SCHEME.length));
            if (!mail?.messageId) return children;
            const { messageId, accountId } = mail;
            const label = accountLabel(accountId);
            return (
              <>
                <button
                  type="button"
                  className={styles.mailLink}
                  onClick={() => onOpenMail(messageId, accountId)}
                  title={`${mail.from}\n${new Date(mail.date).toLocaleString()}\n${mail.folder}`}
                >
                  {children}
                </button>
                {label && <span className={styles.accountTag}>{label}</span>}
              </>
            );
          }
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
