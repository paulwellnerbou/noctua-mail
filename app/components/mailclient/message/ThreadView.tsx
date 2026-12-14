import React from "react";
import type { Message } from "@/lib/data";
import { Text } from "@radix-ui/themes";
import { isMessageContentMissing } from "@/lib/ui/messageView";
import ThreadMessageCard from "./ThreadMessageCard";
import type { ThreadMessageCardProps } from "./ThreadMessageCard";
import { getRenderedThreadMessages } from "./threadViewState";
import styles from "./ThreadView.module.css";

type ThreadViewProps = {
  showComposeInline: boolean;
  activeMessage: Message | null;
  activeThread: Message[];
  supportsThreads: boolean;
  threadContentById: Record<string, Message[]>;
  threadContentLoading: string | null;
  threadContentErrorById: Record<string, string>;
  messageCardProps: Omit<ThreadMessageCardProps, "message">;
  composeDraftId: string | null;
  composeReplyMessageId: string | null;
  renderComposeInlineCard: (() => React.ReactNode) | null;
};

export default function ThreadView({
  showComposeInline,
  activeMessage,
  activeThread,
  supportsThreads,
  threadContentById,
  threadContentLoading,
  threadContentErrorById,
  messageCardProps,
  composeDraftId,
  composeReplyMessageId,
  renderComposeInlineCard
}: ThreadViewProps) {
  return (
    <>
      {activeMessage ? (
        (() => {
          const activeThreadId =
            activeMessage.threadId ?? activeMessage.messageId ?? activeMessage.id;
          const isThreadLoading = Boolean(
            activeThreadId && threadContentLoading === activeThreadId
          );
          const activeThreadError = activeThreadId ? threadContentErrorById[activeThreadId] : "";
          const visibleThread = getRenderedThreadMessages({
            activeMessage,
            activeThread,
            supportsThreads,
            threadContentById,
            threadContentLoading,
            showComposeInline,
            composeDraftId
          });
          const { threadViewMode, collapsedMessages } = messageCardProps;
          return (
            <>
              {visibleThread.map((message) => {
                const contentMissing = isMessageContentMissing(message);
                const isCompactCollapsed =
                  threadViewMode === "compact" && Boolean(collapsedMessages[message.id]);
                return (
                <div
                  key={message.id}
                  className={`${styles.threadItem} ${isCompactCollapsed ? styles.compactThreadItem : ""}`}
                >
                  <ThreadMessageCard
                    message={message}
                    bodyLoading={isThreadLoading && contentMissing}
                    bodyLoadError={
                      !isThreadLoading && contentMissing ? activeThreadError || null : null
                    }
                    {...messageCardProps}
                  />
                  {composeReplyMessageId === message.id && renderComposeInlineCard?.()}
                </div>
                );
              })}
            </>
          );
        })()
      ) : showComposeInline ? null : (
        <Text size="2" color="gray" className={styles.empty}>
          Select a message to view the thread.
        </Text>
      )}
    </>
  );
}
