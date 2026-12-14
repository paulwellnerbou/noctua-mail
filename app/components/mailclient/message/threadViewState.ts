import type { Message } from "@/lib/data";
import { isMessageContentMissing } from "@/lib/ui/messageView";
import type { ComposeMode, ComposeView } from "../composition/composeTypes";

export function getVisibleThreadMessages(params: {
  activeThread: Message[];
  showComposeInline: boolean;
  composeDraftId: string | null;
}) {
  const { activeThread, showComposeInline, composeDraftId } = params;
  if (!showComposeInline || !composeDraftId) {
    return activeThread;
  }
  return activeThread.filter((message) => message.id !== composeDraftId);
}

// The messages ThreadView actually renders. Inline compose placement must be
// derived from this list rather than `activeThread`: a slot beneath a message
// that is not rendered leaves the composer with nowhere to mount.
export function getRenderedThreadMessages(params: {
  activeMessage: Message | null | undefined;
  activeThread: Message[];
  supportsThreads: boolean;
  threadContentById: Record<string, Message[]>;
  threadContentLoading: string | null;
  showComposeInline: boolean;
  composeDraftId: string | null;
}) {
  const {
    activeMessage,
    activeThread,
    supportsThreads,
    threadContentById,
    threadContentLoading,
    showComposeInline,
    composeDraftId
  } = params;
  if (!activeMessage) return [];
  const activeThreadId = activeMessage.threadId ?? activeMessage.messageId ?? activeMessage.id;
  const hasFullThread = (threadContentById[activeThreadId]?.length ?? 0) > 0;
  const isThreadLoading = threadContentLoading === activeThreadId;
  // When threads are disabled, the right pane shows only the selected
  // message — `activeThread` may still contain siblings (from the
  // `threadContentById` cache or threadId matches in the visible list).
  const showOnlyActiveMessage = !supportsThreads || (isThreadLoading && !hasFullThread);
  // A mail opened from outside the current list has no local thread to show
  // until its content is there.
  const baseThread = showOnlyActiveMessage || activeThread.length === 0
    ? [activeThread.find((item) => item.id === activeMessage.id) ?? activeMessage]
    : activeThread;
  return getVisibleThreadMessages({ activeThread: baseThread, showComposeInline, composeDraftId });
}

export function getInlineComposePlacement(params: {
  activeThread: Message[];
  showComposeInline: boolean;
  composeReplyMessage: Message | null;
}) {
  const { activeThread, showComposeInline, composeReplyMessage } = params;
  const replyMessageInThread = composeReplyMessage
    ? activeThread.some((message) => message.id === composeReplyMessage.id)
    : false;

  return {
    replyMessageInThread,
    showComposeAtTop: showComposeInline && (!composeReplyMessage || !replyMessageInThread),
    composeReplyMessageId:
      showComposeInline && replyMessageInThread && composeReplyMessage
        ? composeReplyMessage.id
        : null
  };
}

export function getComposeThreadFocusMessageId(params: {
  showComposeInline: boolean;
  composeReplyMessage: Pick<Message, "id"> | null;
  activeMessage: Pick<Message, "id"> | null | undefined;
  composeDraftId: string | null;
}) {
  const { showComposeInline, composeReplyMessage, activeMessage, composeDraftId } = params;
  if (!showComposeInline) return null;
  return composeReplyMessage?.id ?? activeMessage?.id ?? composeDraftId;
}

type ThreadKeyFields = Pick<Message, "id" | "threadId" | "messageId">;

export const getThreadKey = (message: ThreadKeyFields) =>
  message.threadId ?? message.messageId ?? message.id;

// Whether the composer has to get out of the way for `nextMessage` to be seen.
export function shouldMinimizeComposerForMessage(params: {
  composeOpen: boolean;
  composeView: ComposeView;
  composeMode: ComposeMode;
  currentMessage: ThreadKeyFields | null;
  nextMessage: ThreadKeyFields;
}) {
  const { composeOpen, composeView, composeMode, currentMessage, nextMessage } = params;
  if (!composeOpen || composeView === "minimized") return false;
  // The modal covers the pane, and a docked new mail replaces the thread in it.
  if (composeView === "modal" || composeMode === "new") return true;
  // A docked reply belongs to the thread on screen and stays while moving within it.
  if (composeMode !== "reply" && composeMode !== "replyAll") return false;
  return !currentMessage || getThreadKey(currentMessage) !== getThreadKey(nextMessage);
}

export function doesCachedThreadCoverMessages(params: {
  activeThread: Message[];
  cachedThread?: Message[];
}) {
  const { activeThread, cachedThread } = params;
  if (activeThread.length === 0) return true;
  const cachedIds = new Set((cachedThread ?? []).map((message) => message.id));
  return activeThread.every((message) => cachedIds.has(message.id));
}

/**
 * Whether the thread has to be requested. A cached open mail that still lacks
 * its content counts too: a sync may have stored it in the meantime.
 */
export function needsThreadContentLoad(params: {
  activeMessage: Message;
  localThread: Message[];
  supportsThreads: boolean;
  cachedThread?: Message[];
}) {
  const { activeMessage, localThread, supportsThreads, cachedThread } = params;
  const cachedActive = cachedThread?.find((message) => message.id === activeMessage.id);
  if (!cachedActive || isMessageContentMissing(cachedActive)) return true;
  return (
    supportsThreads && !doesCachedThreadCoverMessages({ activeThread: localThread, cachedThread })
  );
}
