"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from "react";
import { createPortal } from "react-dom";
import type React from "react";
import type { Account, AccountDateFormat, Attachment, Folder, Message, RecipientSuggestion } from "@/lib/data";
import {
  buildComposeInvitePayload,
  normalizeComposeInviteDraft,
  createDefaultComposeInviteDraft,
  type ComposeInviteDraft
} from "@/lib/composeInvite";
import { extractComposeInviteDraftFromSource } from "@/lib/composeInviteMetadata";
import {
  buildAccountDraftDiscardPath,
  buildAccountMessageSourcePath,
  buildAccountSmtpSendPath
} from "@/lib/accountApiPaths";
import { hasHtmlContent, isMessageContentMissing } from "@/lib/ui/messageView";
import { useSyncedRef } from "@/lib/ui/latestRef";
import { COMPOSE_OPENING_NOTICE_DELAY_MS } from "../constants";
import type { NoticeInput } from "../types";
import { createRandomId } from "../utils/clientHelpers";
import {
  removeDetachedComposeHandoff,
  pruneExpiredDetachedComposeHandoffs,
  writeDetachedComposeHandoff,
  type DetachedComposeOutcome
} from "@/lib/ui/detachedComposeHandoff";
import { closeDetachedWindow, openDetachedWindowConfirmed } from "@/lib/ui/openDetachedWindow";
import { formatComposePageTitle } from "@/lib/appBranding";
import { decidePostSendSentSync, type SyncMode } from "@/lib/syncPolicy";
import { logSyncPolicyCall } from "@/lib/syncPolicyLogging";
import { buildSendPayload } from "./buildSendPayload";
import ComposeInlineCard from "./ComposeInlineCard";
import ComposeMessageField from "./ComposeMessageField";
import ComposeMinimized from "./ComposeMinimized";
import ComposeModal from "./ComposeModal";
import { ComposeContextProvider, type ComposeContextValue } from "./ComposeContext";
import { getDraftChangeState } from "./draftSaveUtils";
import { normalizeHtmlDerivedText } from "./composeTextNormalization";
import { resetComposeSession } from "./resetComposeSession";
import { useComposeController } from "./useComposeController";
import { useComposeDraftAutoSave } from "./useComposeDraftAutoSave";
import {
  getComposeAttachmentLoadState,
  pruneUnreferencedInlineAttachments,
  useComposeHandlers
} from "./useComposeHandlers";
import { useComposeState } from "./useComposeState";
import { useComposeTranslation } from "./useComposeTranslation";
import { focusFirstComposeField, useComposeViewEffects } from "./useComposeViewEffects";
import { useDraftManager } from "./useDraftManager";
import type { ComposeMode } from "./composeTypes";

const ATTACHMENT_LOAD_BLOCK_MESSAGE = {
  loading: "Attachments are still loading. Try again in a moment.",
  error: "Some attachments could not be loaded. Retry or remove them first."
} as const;

type Signature = {
  id: string;
  name: string;
  body: string;
};

type SyncFolderWithBackground = (
  folderId: string,
  allowRefresh?: boolean,
  mode?: SyncMode,
  options?: {
    backfillUids?: number[];
    fullSyncReason?: string;
    triggerId?: string;
    [key: string]: unknown;
  }
) => Promise<unknown> | unknown;

export type ComposeOpenPrefill = {
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  body?: string;
  // Note: `mailto:` URLs may carry `in-reply-to`/`references` headers, but they
  // are intentionally NOT plumbed here. buildSendPayload only emits those
  // headers when shouldThreadComposeForMode(mode) is true (reply/forward/edit),
  // and the mailto entry point uses mode "new". Adding the fields would set
  // composeReplyHeaders state but they'd silently drop on send — worse than not
  // claiming the feature. Plumb through a "newReply" mode if we ever need it.
};

export type ComposeOrchestratorHandle = {
  /**
   * Render the inline compose card. Returned from the handle so MailClient can
   * place it both at the top of the thread and inline beneath a reply target
   * via ThreadView's render-prop.
   */
  renderInlineCard: (wrapperClassName?: string) => React.ReactNode;
  /** Reset all compose state — used when the active account changes. */
  resetSession: () => void;
  /**
   * Save the mail being written before the active account changes. It takes no
   * input until the returned release is called. Null when it has to stay open,
   * which the user is told.
   */
  leaveOpenMail: () => Promise<(() => void) | null>;
  /**
   * Open the compose surface. Hydrates attachments for edit/forward modes and
   * picks the preferred tab from the per-message tab state before handing off
   * to the underlying controller. When `prefill` is provided (only honored for
   * mode === "new" without a source message), the fields are applied after the
   * controller initializes blank state — used by the `mailto:` entry point.
   */
  openCompose: (
    mode: ComposeMode,
    message?: Message,
    asNew?: boolean,
    prefill?: ComposeOpenPrefill
  ) => Promise<void>;
  /** Restore a saved handoff while retaining reply/forward send semantics. */
  openDetachedCompose: (
    draft: Message | null,
    context: { mode: ComposeMode; sourceMessage: Message | null }
  ) => Promise<void>;
  /** Imperative setter used by MailClient's list selection auto-minimize. */
  setComposeView: React.Dispatch<React.SetStateAction<"inline" | "modal" | "minimized">>;
};

export type ComposeOrchestratorProps = {
  // Account context
  activeAccountId: string;
  currentAccount: Account | null;
  accountDateFormat: AccountDateFormat;
  defaultSignatureId: string;
  accountSignatures: Signature[];
  darkMode: boolean;

  // External data
  activeThread: Message[];
  messageById: Map<string, Message>;
  viewMessage: Message | null;
  searchScope: string;
  activeFolderId: string | null;
  isDraftsFolder: (folderId?: string | null) => boolean;

  // Callbacks / state setters from outside
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
  setViewMessage: React.Dispatch<React.SetStateAction<Message | null>>;
  setActiveMessageId: React.Dispatch<React.SetStateAction<string>>;
  suppressDraftDeleteReconcile: (draftId: string | null) => void;
  removeDraftFromUi: (draftId: string | null) => void;
  reconcileSavedDraftInUi: (savedDraft: Message, previousDraftId: string | null) => void;
  refreshFolders: () => Promise<unknown>;
  refreshMailboxData: () => Promise<unknown>;

  // Send-path collaborators
  pushNotice: (input: NoticeInput) => void;
  dismissNotice: (noticeId: string) => void;
  evictThreadCache: (threadId: string) => void;
  updateFlagState: (
    message: Message,
    flag: "seen" | "answered" | "flagged" | "draft" | "deleted",
    value: boolean
  ) => Promise<unknown> | unknown;
  updateKeywordFlag: (message: Message, keyword: string, value: boolean) => Promise<unknown> | unknown;
  accountFolders: Folder[];
  findSentFolder: () => Folder | null;
  syncFolderWithBackgroundRef: React.RefObject<SyncFolderWithBackground>;

  // openCompose wrapper collaborators
  //
  // Returns the editor-eligible body panel the user has selected for
  // `messageId` in the message-view pane ("html" / "text" / "markdown"),
  // or undefined if no selection has been made or the selection is
  // "source" (which has no compose-editor analogue). Used so the
  // compose surface matches the rendering the user was just looking
  // at. The underlying map lives in `MessageViewOrchestrator`.
  getPreferredComposeTab: (messageId: string) => "html" | "text" | "markdown" | undefined;
  isDraftMessage: (message: Message) => boolean;
  ensureMessageContent: (
    message: Message,
    options?: { manual?: boolean }
  ) => Promise<Message | null | undefined>;

  // Recipient / formatting helpers
  applyRecipientSelection: (
    current: string,
    selection: RecipientSuggestion,
    setter: React.Dispatch<React.SetStateAction<string>>,
    focusAfter?: "to" | "cc" | "bcc" | null
  ) => string;
  loadRecipientOptions: (query: string, signal: AbortSignal) => Promise<RecipientSuggestion[]>;
  clearRecipientSuggestionCache: (accountId: string) => void;
  getComposeToken: (value: string) => string;
  formatRelativeTime: (timestamp: number | null) => string;
  fromValue: string;

  // Utilities
  apiFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  reportError: (message: string) => void;
  readErrorMessage: (res: Response) => Promise<string>;
  stripHtml: (value: string) => string;

  // Visibility flags (derived in MailClient so they can drive layout)
  showComposeInline: boolean;
  showComposeModal: boolean;
  showComposeMinimized: boolean;

  /**
   * Fires whenever `draftSavedAt` changes so MailClient can drive its
   * second-by-second relative-time refresh. MailClient renders the
   * "saved N seconds ago" indicator and needs to re-render on every
   * tick while a saved draft exists.
   */
  onDraftSavedAtChange?: (timestamp: number | null) => void;

  /**
   * Fires whenever the compose state values that MailClient consumes
   * reactively change (thread focus, active message suppression, inline
   * compose placement, thread auto-collapse on compose focus). MailClient
   * mirrors these in its own `useState` so that existing memos and effects
   * keep their dependency semantics.
   */
  onComposeMirrorChange?: (mirror: ComposeMirror) => void;

  /** Run the compose session inside its own browser/native window. */
  detachedWindow?: boolean;

  /** Called synchronously before a detached window closes successfully. */
  onDetachedComposeOutcome?: (
    outcome: DetachedComposeOutcome,
    draftId: string | null,
    /** For the main window to show: this one closes. */
    notices?: NoticeInput[]
  ) => void;

  /** How long a mail that is handed over waits for its save, on top of the time its upload may take. */
  handoffSaveLimitMs?: number;
};

/**
 * The subset of compose state that MailClient needs to react to for layout
 * and selection-related effects. Emitted via `onComposeMirrorChange`.
 */
export type ComposeMirror = {
  composeOpen: boolean;
  composeView: "inline" | "modal" | "minimized";
  composeMode: ComposeMode;
  composeSubject: string;
  composeDraftId: string | null;
  composeReplyMessage: Message | null;
  hasUnsavedChanges: boolean;
  draftSaving: boolean;
  sendingMail: boolean;
  discardingDraft: boolean;
  /** The composer takes no input: the keys typed meanwhile are not for the mail list either. */
  handingOver: boolean;
};

function ComposeOrchestratorImpl(
  {
    activeAccountId,
    currentAccount,
    accountDateFormat,
    defaultSignatureId,
    accountSignatures,
    darkMode,
    activeThread,
    messageById,
    viewMessage,
    searchScope,
    activeFolderId,
    isDraftsFolder,
    setMessages,
    setViewMessage,
    setActiveMessageId,
    suppressDraftDeleteReconcile,
    removeDraftFromUi,
    reconcileSavedDraftInUi,
    refreshFolders,
    refreshMailboxData,
    pushNotice,
    dismissNotice,
    evictThreadCache,
    updateFlagState,
    updateKeywordFlag,
    accountFolders,
    findSentFolder,
    syncFolderWithBackgroundRef,
    getPreferredComposeTab,
    isDraftMessage,
    ensureMessageContent,
    applyRecipientSelection,
    loadRecipientOptions,
    clearRecipientSuggestionCache,
    getComposeToken,
    formatRelativeTime,
    fromValue,
    apiFetch,
    reportError,
    readErrorMessage,
    stripHtml,
    showComposeInline,
    showComposeModal,
    showComposeMinimized,
    onDraftSavedAtChange,
    onComposeMirrorChange,
    detachedWindow = false,
    onDetachedComposeOutcome,
    handoffSaveLimitMs
  }: ComposeOrchestratorProps,
  ref: React.ForwardedRef<ComposeOrchestratorHandle>
) {
  const compose = useComposeState();
  // The inline card stays in this component's render tree so state updates
  // propagate via context; its DOM is portalled into a caller-supplied slot.
  const [inlineSlotEl, setInlineSlotEl] = useState<HTMLDivElement | null>(null);
  const [detachingCompose, setDetachingCompose] = useState(false);
  const detachingComposeRef = useRef(false);
  const closingDetachedComposeRef = useRef(false);
  const discardingDraftRequestRef = useRef(false);
  // The save of the open mail for a mail that takes its place, while it runs.
  const openMailSaveRef = useRef<Promise<boolean> | null>(null);
  // Mails on their way to take the place of the open one, from the save of
  // that one until they are loaded or another mail is loaded in their place.
  // Meanwhile it takes no input and is not sent, discarded or moved to its
  // own window.
  const replacementsRef = useRef(0);
  const [replacingOpenMail, setReplacingOpenMail] = useState(false);
  // The send has not closed its mail yet. What it does after that takes
  // seconds and concerns no mail that is open then.
  const sendHoldsOpenMailRef = useRef(false);
  // `inert` takes the focus out of the composer for a hand-over.
  const focusBeforeHandOverRef = useRef<HTMLElement | null>(null);
  const composeInitRef = useRef<{
    token: number;
    key: string | null;
    release: (() => void) | null;
  }>({ token: 0, key: null, release: null });
  const {
    composeOpen,
    setComposeOpen,
    composeView,
    setComposeView,
    composeDraftId,
    setComposeDraftId,
    composeMode,
    composeTo,
    setComposeTo,
    composeCc,
    setComposeCc,
    composeBcc,
    setComposeBcc,
    composeSubject,
    setComposeSubject,
    composeBody,
    setComposeBody,
    composeBodyDebounceRef,
    composeBodyLastUpdateRef,
    composeIncludeInvite,
    setComposeIncludeInvite,
    composeInviteLocation,
    setComposeInviteLocation,
    composeInviteStart,
    setComposeInviteStart,
    composeInviteEnd,
    setComposeInviteEnd,
    composeInviteAllDay,
    setComposeInviteAllDay,
    composeInviteRecurrenceRule,
    setComposeInviteRecurrenceRule,
    composeHtml,
    setComposeHtml,
    composeHtmlText,
    setComposeHtmlText,
    composeMarkdown,
    composeMarkdownRef,
    setComposeMarkdown,
    composeOpenedAt,
    composeSignatureId,
    setComposeSignatureId,
    signatureMenuOpen,
    setSignatureMenuOpen,
    composeReplyMessage,
    composeTab,
    setComposeTab,
    composeShowBcc,
    setComposeShowBcc,
    composeStripImages,
    setComposeStripImages,
    composeIncludeOriginal,
    setComposeIncludeOriginal,
    composeQuoteHtml,
    setComposeQuoteHtml,
    composeQuotedHtml,
    setComposeQuotedHtml,
    composeQuotedText,
    setComposeQuotedText,
    composeReplyHeaders,
    composeAttachments,
    setComposeAttachments,
    composeDragActive,
    setComposeDragActive,
    pendingImageDrop,
    setPendingImageDrop,
    composeEditorReset,
    setComposeEditorReset,
    composeQuotedParts,
    setComposeQuotedParts,
    composeQuotedHtmlEdited,
    composeSize,
    setComposeSize,
    composeResizing,
    setComposeResizing,
    composeResizeRef,
    composeModalRef,
    composeTextRef,
    composeSelectionRef,
    composeDragDepthRef,
    composeCardRef,
    sendingMail,
    setSendingMail,
    sendingMailRef,
    draftSaving,
    setDraftSaving,
    draftSavedAt,
    setDraftSavedAt,
    draftSaveError,
    setDraftSaveError,
    discardingDraft,
    setDiscardingDraft,
    draftSaveTimerRef,
    draftSaveInFlightRef,
    pendingDraftSaveRef,
    composeSessionVersionRef,
    composeDraftIdRef,
    lastDraftHashRef,
    currentDraftHashRef,
    composeBaselineHashRef,
    composeDirtyRef,
    composeEditorInitRef,
    composeLastEditedRef
  } = compose;

  const composeRef = useRef(compose);
  useSyncedRef(composeRef, compose);

  // Cleanup debounce timer on unmount
  useEffect(() => {
    return () => {
      // Intentionally read the latest timer at unmount; it may have been
      // replaced after this cleanup was registered.
      if (composeBodyDebounceRef.current) {
        // eslint-disable-next-line react-hooks/exhaustive-deps
        clearTimeout(composeBodyDebounceRef.current);
      }
    };
  }, [composeBodyDebounceRef]);

  // Keep the draft-id ref in sync with the state value.
  useEffect(() => {
    composeDraftIdRef.current = composeDraftId;
  }, [composeDraftId, composeDraftIdRef]);

  // Propagate `draftSavedAt` changes so MailClient can drive its
  // "saved N seconds ago" relative-time indicator.
  useEffect(() => {
    onDraftSavedAtChange?.(draftSavedAt);
  }, [draftSavedAt, onDraftSavedAtChange]);

  const selectedSignature =
    accountSignatures.find((signature) => signature.id === composeSignatureId) ?? null;

  const composeTranslation = useComposeTranslation({
    activeAccountId,
    enabled: Boolean(currentAccount?.deepl?.enabled && currentAccount?.deepl?.hasApiKey),
    composeTab,
    composeBody,
    composeHtml,
    composeHtmlText,
    composeTextRef,
    composeMarkdownRef,
    composeBodyDebounceRef,
    composeDirtyRef,
    composeLastEditedRef,
    composeSessionVersionRef,
    setComposeBody,
    setComposeHtml,
    setComposeHtmlText,
    setComposeMarkdown,
    setComposeEditorReset,
    stripHtml,
    apiFetch
  });
  const resetComposeTranslation = composeTranslation.reset;

  const {
    addComposeFiles,
    addDroppedFiles,
    removeComposeAttachment,
    handleInlineImage,
    handleComposeDragEnter,
    handleComposeDragLeave,
    handleComposeDragOver,
    handleComposeDrop,
    handleComposeAttachmentPick,
    loadComposeSourceAttachments,
    startComposeAttachmentLoads,
    retryComposeAttachmentLoad,
    abortComposeAttachmentLoads
  } = useComposeHandlers({
    composeDirtyRef,
    composeDragDepthRef,
    setComposeDragActive,
    setComposeAttachments,
    setPendingImageDrop,
    apiFetch
  });

  // Prune inline attachments whose referenced data URLs no longer appear in the
  // HTML body — prevents stale inline uploads from being sent.
  useEffect(() => {
    if (composeTab !== "html") return;
    const referencedHtml = `${composeHtml}${
      composeIncludeOriginal && !composeQuotedHtmlEdited ? composeQuotedHtml : ""
    }`;
    setComposeAttachments((prev) => {
      return pruneUnreferencedInlineAttachments(prev, referencedHtml);
    });
  }, [
    composeHtml,
    composeIncludeOriginal,
    composeQuotedHtml,
    composeQuotedHtmlEdited,
    composeTab,
    setComposeAttachments
  ]);

  const attachmentLoadState = getComposeAttachmentLoadState(composeAttachments);

  // Every way of closing the composer (cancel, discard, send, session reset,
  // hand-off) ends here, so background downloads never outlive it.
  useEffect(() => {
    if (!composeOpen) abortComposeAttachmentLoads();
  }, [abortComposeAttachmentLoads, composeOpen]);
  useEffect(() => abortComposeAttachmentLoads, [abortComposeAttachmentLoads]);

  const currentComposeInviteDraft =useMemo<ComposeInviteDraft | null>(
    () =>
      composeIncludeInvite
        ? normalizeComposeInviteDraft({
            location: composeInviteLocation,
            start: composeInviteStart,
            end: composeInviteEnd,
            allDay: composeInviteAllDay,
            recurrenceRule: composeInviteRecurrenceRule
          })
        : null,
    [
      composeIncludeInvite,
      composeInviteAllDay,
      composeInviteEnd,
      composeInviteLocation,
      composeInviteRecurrenceRule,
      composeInviteStart
    ]
  );

  const {
    applySignatureToCompose,
    buildComposePayload,
    openCompose: openComposeInternal,
    popOutCompose,
    popInCompose,
    minimizeCompose
  } = useComposeController({
    compose,
    currentAccount,
    defaultSignatureId,
    accountDateFormat,
    stripHtml,
    normalizeHtmlDerivedText,
    setDraftSaving,
    setDraftSavedAt,
    setDraftSaveError,
    findMessageByMessageId: (messageId: string) =>
      activeThread.find((msg) => msg.messageId === messageId)
  });

  useComposeViewEffects({
    showComposeInline,
    composeReplyMessageId: composeReplyMessage?.id ?? null,
    composeCardRef,
    composeTab,
    composeOpen,
    composeView,
    composeMode,
    activeFolderId: activeFolderId ?? "",
    composeModalRef,
    composeTextRef,
    composeResizeRef,
    composeResizing,
    setComposeOpen,
    setComposeSize,
    setComposeResizing
  });

  const {
    saveDraft,
    handleDiscardDraft,
    handleSaveDraft,
    saveDraftForHandoff,
    flushPendingDraftSaves
  } = useDraftManager({
    activeAccountId,
    composeOpen,
    composeTab,
    composeTo,
    composeCc,
    composeBcc,
    composeSubject,
    composeInvite: currentComposeInviteDraft,
    composeQuotedHtmlEdited,
    composeReplyHeaders,
    composeDraftId,
    setComposeDraftId,
    setDraftSaving,
    setDraftSavedAt,
    setDraftSaveError,
    setDiscardingDraft,
    setComposeOpen,
    setComposeView,
    composeDraftIdRef,
    lastDraftHashRef,
    currentDraftHashRef,
    composeBaselineHashRef,
    composeDirtyRef,
    composeLastEditedRef,
    composeTextRef,
    composeSelectionRef,
    pendingDraftSaveRef,
    draftSaveInFlightRef,
    composeSessionVersionRef,
    viewMessage,
    setMessages,
    setViewMessage,
    setActiveMessageId,
    searchScope,
    activeFolderId,
    isDraftsFolder,
    suppressDraftDeleteReconcile,
    removeDraftFromUi,
    reconcileSavedDraftInUi,
    refreshFolders,
    refreshMailboxData,
    apiFetch,
    reportError,
    readErrorMessage,
    buildComposePayload,
    handoffSaveLimitMs
  });

  useComposeDraftAutoSave({
    composeOpen,
    sendingMail,
    draftSaving,
    composeTo,
    composeCc,
    composeBcc,
    composeSubject,
    composeInvite: currentComposeInviteDraft,
    composeBody,
    composeHtml,
    composeHtmlText,
    composeMarkdown,
    composeQuotedHtml,
    composeQuoteHtml,
    composeIncludeOriginal,
    composeStripImages,
    composeQuotedHtmlEdited,
    composeTab,
    composeDraftId,
    composeReplyHeaders,
    composeAttachments,
    lastDraftHashRef,
    currentDraftHashRef,
    composeBaselineHashRef,
    composeDirtyRef,
    composeLastEditedRef,
    draftSaveTimerRef,
    buildComposePayload,
    saveDraft
  });

  const cancelDraftAutoSave = useCallback(() => {
    if (draftSaveTimerRef.current !== null) {
      clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    }
    pendingDraftSaveRef.current = null;
    composeSessionVersionRef.current += 1;
    setDraftSaving(false);
  }, [
    composeSessionVersionRef,
    draftSaveTimerRef,
    pendingDraftSaveRef,
    setDraftSaving
  ]);

  const rememberComposerFocus = useCallback(() => {
    const focused = document.activeElement;
    const inComposer =
      composeModalRef.current?.contains(focused) || composeCardRef.current?.contains(focused);
    focusBeforeHandOverRef.current = focused instanceof HTMLElement && inComposer ? focused : null;
  }, [composeCardRef, composeModalRef]);

  const handingOver = detachingCompose || replacingOpenMail;
  // The focus returns to where it was, or to the first field of the mail that
  // took the place of the one it was in: each mail gets fields of its own.
  useEffect(() => {
    if (handingOver || !focusBeforeHandOverRef.current) return;
    const composer = composeView === "modal" ? composeModalRef.current : composeCardRef.current;
    // The thread view gets its slot only after a mail is opened in it, and
    // it always gets one (getInlineComposePlacement).
    if (composeOpen && composeView === "inline" && !composer) return;
    const focused = focusBeforeHandOverRef.current;
    focusBeforeHandOverRef.current = null;
    if (!composeOpen || document.activeElement !== document.body) return;
    if (focused.isConnected) {
      focused.focus();
      return;
    }
    focusFirstComposeField(composer);
  }, [composeCardRef, composeModalRef, composeOpen, composeView, handingOver, inlineSlotEl]);

  const handleDiscardDraftWithCancel = useCallback(async () => {
    if (discardingDraftRequestRef.current || sendingMailRef.current || replacementsRef.current > 0) return;
    discardingDraftRequestRef.current = true;
    // Cancel a pending debounced auto-save before discarding, mirroring the
    // send path. Without this, a timer scheduled just before the user clicks
    // Discard can fire mid-discard and enqueue a fresh save, re-creating the
    // draft after it was discarded. We clear only the timer here (not the
    // session version) so the discard's own `flushPendingDraftSaves` can still
    // settle any already-running save and learn the final draft id; the
    // version bump that neutralizes a late save happens inside the discard.
    const discardedDraftId = composeDraftIdRef.current;
    if (draftSaveTimerRef.current !== null) {
      clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    }
    try {
      const discarded = await handleDiscardDraft();
      if (discarded && detachedWindow) {
        onDetachedComposeOutcome?.("discarded", discardedDraftId);
        closeDetachedWindow();
      }
    } finally {
      discardingDraftRequestRef.current = false;
    }
  }, [
    detachedWindow,
    composeDraftIdRef,
    draftSaveTimerRef,
    handleDiscardDraft,
    onDetachedComposeOutcome,
    sendingMailRef
  ]);

  const openComposeInNewWindow = useCallback(async () => {
    if (
      detachedWindow ||
      !activeAccountId ||
      detachingComposeRef.current ||
      sendingMailRef.current ||
      discardingDraftRequestRef.current ||
      replacementsRef.current > 0
    ) return;
    if (attachmentLoadState) {
      reportError(ATTACHMENT_LOAD_BLOCK_MESSAGE[attachmentLoadState]);
      return;
    }
    detachingComposeRef.current = true;
    rememberComposerFocus();
    setDetachingCompose(true);
    const handoffId = createRandomId();
    const createdAtMs = Date.now();
    const baseHandoff = {
      version: 1 as const,
      accountId: activeAccountId,
      mode: composeMode,
      sourceMessageId: composeReplyMessage?.id ?? null,
      draftId: composeDraftIdRef.current,
      createdAtMs,
      updatedAtMs: createdAtMs
    };
    try {
      pruneExpiredDetachedComposeHandoffs(createdAtMs);
      writeDetachedComposeHandoff(handoffId, {
        ...baseHandoff,
        status: "preparing"
      });
      const openResult = await openDetachedWindowConfirmed(
        `/compose/window?handoff=${encodeURIComponent(handoffId)}`,
        { width: 1040, height: 840, title: formatComposePageTitle(composeSubject) }
      );
      if (!openResult.opened) {
        removeDetachedComposeHandoff(handoffId);
        pushNotice({
          type: "warning",
          title: "Could not open composer window",
          description: openResult.error
            ? "The desktop window could not be created. Your message remains open here."
            : "Allow pop-ups to open the composer in a new window."
        });
        return;
      }

      const handoff = await saveDraftForHandoff();
      if (!handoff.saved || (handoff.hasContent && !handoff.draftId)) {
        writeDetachedComposeHandoff(handoffId, {
          ...baseHandoff,
          status: "error",
          draftId: handoff.draftId,
          message: "The draft could not be saved before opening the new window.",
          updatedAtMs: Date.now()
        });
        return;
      }
      writeDetachedComposeHandoff(handoffId, {
        ...baseHandoff,
        status: "ready",
        draftId: handoff.draftId,
        updatedAtMs: Date.now()
      });
      cancelDraftAutoSave();
      setComposeOpen(false);
      setComposeView("inline");
    } catch (error) {
      removeDetachedComposeHandoff(handoffId);
      reportError("The composer handoff could not be created.");
      if (error instanceof Error) {
        console.error("[noctua] detached composer handoff failed:", error);
      }
    } finally {
      detachingComposeRef.current = false;
      setDetachingCompose(false);
    }
  }, [
    activeAccountId,
    attachmentLoadState,
    cancelDraftAutoSave,
    composeDraftIdRef,
    composeMode,
    composeReplyMessage,
    composeSubject,
    detachedWindow,
    pushNotice,
    rememberComposerFocus,
    reportError,
    saveDraftForHandoff,
    sendingMailRef,
    setComposeOpen,
    setComposeView
  ]);

  const closeDetachedCompose = useCallback(async () => {
    if (
      !detachedWindow ||
      closingDetachedComposeRef.current ||
      sendingMailRef.current ||
      discardingDraftRequestRef.current
    ) return;
    if (attachmentLoadState) {
      reportError(ATTACHMENT_LOAD_BLOCK_MESSAGE[attachmentLoadState]);
      return;
    }
    closingDetachedComposeRef.current = true;
    setDetachingCompose(true);
    try {
      const saved = await saveDraftForHandoff();
      if (!saved.saved || (saved.hasContent && !saved.draftId)) {
        reportError("The draft could not be saved. Keep this window open and try again.");
        closingDetachedComposeRef.current = false;
        setDetachingCompose(false);
        return;
      }
      cancelDraftAutoSave();
      onDetachedComposeOutcome?.("saved", saved.draftId);
      closeDetachedWindow();
    } catch {
      closingDetachedComposeRef.current = false;
      setDetachingCompose(false);
      reportError("The draft could not be saved. Keep this window open and try again.");
    }
  }, [
    attachmentLoadState,
    cancelDraftAutoSave,
    detachedWindow,
    onDetachedComposeOutcome,
    reportError,
    saveDraftForHandoff,
    sendingMailRef
  ]);

  const resetAfterSend = useCallback(() => {
    setComposeOpen(false);
    setComposeDraftId(null);
    setComposeAttachments([]);
    lastDraftHashRef.current = "";
    currentDraftHashRef.current = "";
    composeBaselineHashRef.current = null;
    setComposeView("inline");
    resetComposeTranslation();
  }, [
    composeBaselineHashRef,
    resetComposeTranslation,
    currentDraftHashRef,
    lastDraftHashRef,
    setComposeAttachments,
    setComposeDraftId,
    setComposeOpen,
    setComposeView
  ]);

  const handleSendMail = async () => {
    // The draft flush below can take seconds while an auto-save's IMAP APPEND
    // settles. Claim the send here, synchronously, so clicks landing in that
    // window bail out instead of each starting their own SMTP send — the
    // button's `disabled` alone is too late, it only applies once React has
    // re-rendered.
    if (sendingMailRef.current || replacementsRef.current > 0) return;
    if (attachmentLoadState) {
      reportError(ATTACHMENT_LOAD_BLOCK_MESSAGE[attachmentLoadState]);
      return;
    }
    const composeInviteDraft = currentComposeInviteDraft;
    if (!composeTo.trim() && !composeCc.trim() && !composeBcc.trim()) {
      reportError("Please add at least one recipient.");
      return;
    }
    const invitePayload =
      composeIncludeInvite ? buildComposeInvitePayload(composeInviteDraft) : undefined;
    if (composeIncludeInvite && !invitePayload) {
      reportError("Please complete the event invitation details before sending.");
      return;
    }
    sendingMailRef.current = true;
    sendHoldsOpenMailRef.current = true;
    setSendingMail(true);
    try {
      // Stop new debounced saves from being scheduled, then let any save that
      // is already running (or queued) finish before we touch the draft. A
      // forward/reply auto-saves a draft on open; if its IMAP APPEND is still
      // in flight when send fires, cancelling outright would orphan that draft
      // on the server (the discard below would run against a not-yet-known
      // draft id). Flushing first lets the save settle and populate
      // `composeDraftIdRef`, so the discard can delete both copies.
      if (draftSaveTimerRef.current !== null) {
        clearTimeout(draftSaveTimerRef.current);
        draftSaveTimerRef.current = null;
      }
      await flushPendingDraftSaves();
      cancelDraftAutoSave();
      const { text, html, markdown, attachments, composeFormat } = buildComposePayload();
      const smtpPayload = buildSendPayload(composeMode, {
        composeTo,
        composeCc,
        composeBcc,
        composeSubject,
        text,
        markdown,
        html,
        attachments,
        invite: invitePayload ?? undefined,
        composeFormat,
        composeReplyHeaders,
        composeReplyMessage,
        accountFromValue: fromValue
      });
      const res = await apiFetch(buildAccountSmtpSendPath(activeAccountId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(smtpPayload)
      });
      if (res.ok) {
        const sendResult = (await res.json().catch(() => null)) as
          | {
              ok?: boolean;
              sentFolderId?: string | null;
              sentMessageUid?: number | null;
              messageId?: string | null;
              inviteScheduled?: boolean;
              inviteEventId?: string | null;
              inviteWarning?: string | null;
            }
          | null;
        if (composeReplyMessage) {
          const threadId =
            composeReplyMessage.threadId ??
            composeReplyMessage.messageId ??
            composeReplyMessage.id;
          evictThreadCache(threadId);
        }
        // Read the draft id from the ref, not the `composeDraftId` state
        // captured in this closure: the flush above may have just created or
        // updated the draft, and the ref reflects that synchronously while
        // the state value is still stale for this render.
        const sentDraftId = composeDraftIdRef.current;
        if (sentDraftId && activeAccountId) {
          suppressDraftDeleteReconcile(sentDraftId);
          removeDraftFromUi(sentDraftId);
          try {
            await apiFetch(buildAccountDraftDiscardPath(activeAccountId, sentDraftId), {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({})
            });
          } catch {
            // ignore draft cleanup errors
          }
        }
        // A detached window keeps its mail until it closes: without it the
        // window would be empty.
        if (!detachedWindow) {
          resetAfterSend();
          sendHoldsOpenMailRef.current = false;
        }
        if (
          (composeMode === "reply" || composeMode === "replyAll") &&
          composeReplyMessage
        ) {
          await updateFlagState(composeReplyMessage, "answered", true);
        }
        if (composeMode === "forward" && composeReplyMessage) {
          await updateKeywordFlag(composeReplyMessage, "$Forwarded", true);
        }
        const sentFolder =
          accountFolders.find((folder) => folder.id === sendResult?.sentFolderId) ?? findSentFolder();
        const sentSyncDecision = decidePostSendSentSync({
          sentFolderId: sentFolder?.id ?? null
        });
        const sentSyncTriggerId = logSyncPolicyCall({
          caller: "post-send-sent-refresh",
          policy: "decidePostSendSentSync",
          accountId: activeAccountId,
          folderId: sentFolder?.id ?? null,
          input: {
            sentFolderId: sentFolder?.id ?? null
          },
          decision: sentSyncDecision
        });
        if (sentSyncDecision.kind === "folder") {
          const sentMessageUid =
            typeof sendResult?.sentMessageUid === "number" && Number.isFinite(sendResult.sentMessageUid)
              ? sendResult.sentMessageUid
              : null;
          await syncFolderWithBackgroundRef.current?.(
            sentSyncDecision.folderId,
            false,
            sentMessageUid !== null ? "new" : sentSyncDecision.mode,
            {
              backfillUids: sentMessageUid !== null ? [sentMessageUid] : undefined,
              fullSyncReason: sentSyncDecision.reason,
              triggerId: sentSyncTriggerId
            }
          );
        }
        const notices: NoticeInput[] = [
          {
            type: "success",
            title: "Email sent.",
            description: composeSubject.trim() ? composeSubject.trim().slice(0, 180) : undefined
          }
        ];
        if (sendResult?.inviteWarning) {
          notices.push({
            type: "warning",
            title: "Invitation email sent",
            description: sendResult.inviteWarning
          });
        }
        if (detachedWindow) {
          onDetachedComposeOutcome?.("sent", sentDraftId, notices);
          resetAfterSend();
          closeDetachedWindow();
          return;
        }
        await refreshFolders();
        if (sentFolder && activeFolderId === sentFolder.id && searchScope === "folder") {
          await refreshMailboxData();
        }
        if (
          composeReplyMessage &&
          (!sentFolder || activeFolderId !== sentFolder.id || searchScope !== "folder")
        ) {
          await refreshMailboxData();
        }
        clearRecipientSuggestionCache(activeAccountId);
        notices.forEach((notice) => pushNotice(notice));
      } else {
        reportError(await readErrorMessage(res));
      }
    } catch (error) {
      reportError(
        error instanceof Error && error.message.trim()
          ? error.message
          : "Failed to send email."
      );
    } finally {
      sendingMailRef.current = false;
      sendHoldsOpenMailRef.current = false;
      setSendingMail(false);
    }
  };

  const applyComposePrefill = (prefill: ComposeOpenPrefill) => {
    if (prefill.to) compose.setComposeTo(prefill.to);
    if (prefill.cc) compose.setComposeCc(prefill.cc);
    if (prefill.bcc) {
      compose.setComposeBcc(prefill.bcc);
      compose.setComposeShowBcc(true);
    }
    if (prefill.subject) compose.setComposeSubject(prefill.subject);
    if (prefill.body) {
      compose.setComposeBody(prefill.body);
      // The HTML editor reads from composeHtml — escape minimally so user-entered
      // angle brackets render as text, not as HTML tags.
      const escapedHtml = prefill.body
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/\n/g, "<br>");
      compose.setComposeHtml(`<p>${escapedHtml}</p>`);
      compose.setComposeHtmlText(prefill.body);
      compose.setComposeMarkdown(prefill.body);
      compose.setComposeEditorReset((prev) => prev + 1);
    }
  };

  const initializeCompose = async (
    mode: ComposeMode,
    message?: Message,
    asNew = false,
    prefill?: ComposeOpenPrefill,
    release: (() => void) | null = null
  ) => {
    // Opening a forward or draft awaits network fetches. Impatient repeat
    // clicks must not each open their own compose session (every one would
    // auto-save its own draft), and a different open must supersede this one.
    const initKey = `${mode}:${message?.id ?? ""}:${asNew ? "new" : ""}`;
    if (message && composeInitRef.current.key === initKey) return;
    const superseded = composeInitRef.current;
    const initToken = superseded.token + 1;
    composeInitRef.current = { token: initToken, key: message ? initKey : null, release };
    const isStale = () => composeInitRef.current.token !== initToken;
    // A superseded open loads on but opens nothing.
    superseded.release?.();

    // The autosave replaces the stored draft, so whatever did not load would be
    // lost: such a draft is not opened. "Edit as new" leaves the stored one alone.
    const editsStoredDraft = mode === "edit" && !asNew;

    // The open mail keeps its downloads until another one takes its place: it
    // stays open when that one cannot be loaded.
    const replaceOpenMail = (...args: Parameters<typeof openComposeInternal>) => {
      abortComposeAttachmentLoads();
      resetComposeTranslation();
      openComposeInternal(...args);
    };

    if (!message) {
      replaceOpenMail(mode, undefined, asNew);
      if (prefill) applyComposePrefill(prefill);
      return;
    }

    const preferredComposeTab = getPreferredComposeTab(message.id);

    const getComposeSourceMessage = (clickedMessage: Message) => {
      const cachedMessage = messageById.get(clickedMessage.id);
      if (!cachedMessage) return clickedMessage;

      const scoreMessage = (candidate: Message) =>
        (hasHtmlContent(candidate.htmlBody) ? 2 : 0) +
        ((candidate.body ?? "").trim().length > 0 ? 1 : 0);

      return scoreMessage(clickedMessage) >= scoreMessage(cachedMessage)
        ? clickedMessage
        : cachedMessage;
    };

    const hydrateDraftComposeMetadata = async (msg: Message) => {
      if (!isDraftMessage(msg)) return msg;
      if (msg.draftInvite) return msg;
      const source = msg.source ?? (msg.hasSource
        ? await apiFetch(buildAccountMessageSourcePath(msg.accountId, msg.id))
            .then(async (response) => {
              if (!response.ok) throw new Error(await readErrorMessage(response));
              const data = (await response.json()) as { source?: string };
              return data.source ?? "";
            })
            .catch((error) => {
              if (!editsStoredDraft) return "";
              console.warn("[noctua] draft source failed", { messageId: msg.id, error });
              throw new Error("This draft could not be loaded completely.");
            })
        : "");
      const draftInvite = source ? extractComposeInviteDraftFromSource(source) : null;
      return draftInvite ? { ...msg, source, draftInvite } : msg;
    };

    const afterOpen = async (msg: Message) => {
      const messageWithDraftMetadata = await hydrateDraftComposeMetadata(msg);
      if (mode === "edit" || mode === "forward") {
        const {
          attachments,
          deferred,
          message: hydratedMessage
        } = await loadComposeSourceAttachments(messageWithDraftMetadata, {
          requireAll: editsStoredDraft
        });
        if (isStale()) return;
        replaceOpenMail(mode, hydratedMessage, asNew, { preferredComposeTab });
        setComposeAttachments(attachments);
        startComposeAttachmentLoads(messageWithDraftMetadata, deferred);
        return;
      }

      if (isStale()) return;
      replaceOpenMail(mode, messageWithDraftMetadata, asNew, { preferredComposeTab });
    };

    try {
      const resolved = getComposeSourceMessage(message);
      const hasText = Boolean((resolved.body ?? "").trim());
      const hasHtml = hasHtmlContent(resolved.htmlBody);
      if (hasText || hasHtml) {
        await afterOpen(resolved);
        return;
      }

      const hydrated = await ensureMessageContent(resolved, { manual: true });
      if (isStale()) return;
      const source = hydrated ?? resolved;
      if (editsStoredDraft && isMessageContentMissing(source)) {
        throw new Error("The text of this draft could not be loaded.");
      }
      await afterOpen(source);
    } catch (error) {
      if (!isStale()) throw error;
    } finally {
      if (!isStale()) composeInitRef.current.key = null;
    }
  };

  // What is still at work on the open mail and ends by closing the mail that
  // is open then, which must not be another one by that time.
  const openMailBusyBeing = () =>
    sendHoldsOpenMailRef.current
      ? "sent"
      : discardingDraftRequestRef.current
        ? "discarded"
        : detachingComposeRef.current
          ? "moved to its own window"
          : null;

  const reportBusyOpenMail = () => {
    const busyBeing = composeOpen ? openMailBusyBeing() : null;
    if (!busyBeing) return false;
    pushNotice({
      type: "info",
      title: `The mail you are writing is still being ${busyBeing}`,
      description: "Try again in a moment."
    });
    return true;
  };

  const holdOpenMail = () => {
    if (replacementsRef.current === 0) rememberComposerFocus();
    replacementsRef.current += 1;
    setReplacingOpenMail(true);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      replacementsRef.current -= 1;
      if (replacementsRef.current === 0) setReplacingOpenMail(false);
    };
  };

  // Until the mail is loaded, only this shows that the click did something.
  const announceOpening = (message: Message) => {
    const id = createRandomId();
    const timer = window.setTimeout(() => {
      pushNotice({
        id,
        type: "info",
        title: "Opening the mail…",
        description: message.subject?.trim() ? message.subject.trim().slice(0, 180) : undefined,
        durationMs: null
      });
    }, COMPOSE_OPENING_NOTICE_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      dismissNotice(id);
    };
  };

  const saveOpenMailOnce = async () => {
    if (!composeOpen || !composeDirtyRef.current) return true;
    if (attachmentLoadState) {
      reportError(ATTACHMENT_LOAD_BLOCK_MESSAGE[attachmentLoadState]);
      return false;
    }
    const kept = await saveDraftForHandoff().catch(() => null);
    if (!kept?.saved || (kept.hasContent && !kept.draftId)) {
      reportError("The mail you are writing could not be saved, so it stays open.");
      return false;
    }
    if (kept.draftId) {
      pushNotice({
        type: "info",
        title: "Saved to Drafts",
        description: composeSubject.trim() ? composeSubject.trim().slice(0, 180) : undefined
      });
    }
    return true;
  };

  // A mail that is opened takes the place of the one being written. Saves what
  // the user changed in that one first; false when it has to stay open. Mails
  // opened while that save runs wait for the same save.
  const saveOpenMail = () => {
    openMailSaveRef.current ??= saveOpenMailOnce().finally(() => {
      openMailSaveRef.current = null;
    });
    return openMailSaveRef.current;
  };

  const leaveOpenMail = async () => {
    if (reportBusyOpenMail()) return null;
    // Also without an open mail: one opened meanwhile is closed by the switch.
    const release = holdOpenMail();
    let saved = false;
    try {
      saved = await saveOpenMail();
    } finally {
      if (!saved) release();
    }
    return saved ? release : null;
  };

  // Most UI entry points intentionally open compose fire-and-forget. Keep that
  // public action rejection-safe while allowing the detached-window bootstrap
  // below to observe initialization failures and replace its loading surface
  // with an error state.
  const openCompose = async (
    mode: ComposeMode,
    message?: Message,
    asNew = false,
    prefill?: ComposeOpenPrefill
  ) => {
    const releases: Array<() => void> = [];
    const release = () => releases.splice(0).forEach((run) => run());
    try {
      // Saving the open draft can give it another id, and `message` is the
      // copy from before that save.
      if (mode === "edit" && !asNew && composeOpen && message?.id === composeDraftIdRef.current) {
        if (composeView === "minimized") setComposeView("modal");
        return;
      }
      if (reportBusyOpenMail()) return;
      if (composeOpen) releases.push(holdOpenMail());
      if (message) releases.push(announceOpening(message));
      if (!(await saveOpenMail())) return;
      await initializeCompose(mode, message, asNew, prefill, release);
    } catch (error) {
      console.error("[noctua] failed to open composer:", error);
      reportError(
        error instanceof Error && error.message.trim()
          ? `Failed to open composer: ${error.message}`
          : "Failed to open composer."
      );
    } finally {
      release();
    }
  };

  const openDetachedCompose = async (
    draft: Message | null,
    context: { mode: ComposeMode; sourceMessage: Message | null }
  ) => {
    if (!draft) {
      await initializeCompose(context.mode, context.sourceMessage ?? undefined);
    } else {
      // Draft fields and attachments must be initialized through edit mode,
      // but reply/forward behavior is semantic state that is not encoded
      // completely in the RFC draft. Restore it explicitly after hydration.
      await initializeCompose("edit", draft);
      compose.setComposeMode(context.mode);
      compose.setComposeReplyMessage(context.sourceMessage);
    }
    setComposeView("inline");
  };

  // Dirty tracking and the last saved hash live in refs so keystrokes don't
  // re-render the orchestrator; the flags derived here refresh on the next
  // state-driven render, which is when the mirror effect and save gating read them.
  const currentDraftChangeState = (() => {
    // eslint-disable-next-line react-hooks/refs
    const preferText = composeTab === "html" && composeLastEditedRef.current === "text";
    const composePayload = buildComposePayload({ preferText });
    return getDraftChangeState({
      draftId: composeDraftId,
      // eslint-disable-next-line react-hooks/refs
      lastSavedHash: lastDraftHashRef.current,
      to: composeTo,
      cc: composeCc,
      bcc: composeBcc,
      subject: composeSubject,
      text: composePayload.text,
      html: composePayload.html,
      attachments: composePayload.attachments,
      invite: currentComposeInviteDraft
    });
  })();
  const canSaveCurrentDraft =
    composeOpen &&
    Boolean(composeDraftId) &&
    !attachmentLoadState &&
    currentDraftChangeState.canManualSave;
  const hasUnsavedChanges =
    composeOpen &&
    // eslint-disable-next-line react-hooks/refs
    composeDirtyRef.current &&
    (currentDraftChangeState.hasContent || Boolean(composeDraftId));

  // Mirror the slice of compose state consumed by the owning window. The
  // detached host also uses the persistence flags for native-close protection.
  useEffect(() => {
    onComposeMirrorChange?.({
      composeOpen,
      composeView,
      composeMode,
      composeSubject,
      composeDraftId,
      composeReplyMessage,
      hasUnsavedChanges,
      draftSaving,
      sendingMail,
      discardingDraft,
      handingOver
    });
  }, [
    composeOpen,
    composeView,
    composeMode,
    composeSubject,
    composeDraftId,
    composeReplyMessage,
    hasUnsavedChanges,
    draftSaving,
    sendingMail,
    discardingDraft,
    handingOver,
    onComposeMirrorChange
  ]);

  const markComposeDirty = useCallback(() => {
    composeDirtyRef.current = true;
  }, [composeDirtyRef]);

  const jumpToMessage = useCallback(
    (messageId: string) => {
      const msg = messageById.get(messageId) ?? null;
      setViewMessage(msg);
      setActiveMessageId(messageId);
    },
    [messageById, setActiveMessageId, setViewMessage]
  );

  const jumpToMessageFromModal = useCallback(
    (messageId: string) => {
      jumpToMessage(messageId);
      setComposeView("inline");
    },
    [jumpToMessage, setComposeView]
  );

  const visibleComposeAttachments = composeAttachments.filter((item) => !item.inline);

  const composeMessageField = (
    <ComposeMessageField
      darkMode={darkMode}
      composeMode={composeMode}
      composeTab={composeTab}
      composeBody={composeBody}
      composeHtml={composeHtml}
      composeHtmlText={composeHtmlText}
      composeMarkdown={composeMarkdown}
      composeInvite={currentComposeInviteDraft}
      composeIncludeOriginal={composeIncludeOriginal}
      composeQuoteHtml={composeQuoteHtml}
      composeQuotedHtml={composeQuotedHtml}
      composeQuotedText={composeQuotedText}
      composeQuotedParts={composeQuotedParts}
      composeStripImages={composeStripImages}
      composeEditorReset={composeEditorReset}
      visibleComposeAttachments={visibleComposeAttachments}
      composeTranslation={composeTranslation.ui}
      onComposeTranslate={composeTranslation.translate}
      onComposeTranslateRevert={composeTranslation.revert}
      onComposeTranslateDismiss={composeTranslation.dismissError}
      onComposeTranslateLangChange={composeTranslation.setTargetLang}
      composeSignatureId={composeSignatureId}
      signatureMenuOpen={signatureMenuOpen}
      selectedSignature={selectedSignature}
      accountSignatures={accountSignatures}
      composeTextRef={composeTextRef}
      composeBodyDebounceRef={composeBodyDebounceRef}
      composeBodyLastUpdateRef={composeBodyLastUpdateRef}
      composeMarkdownRef={composeMarkdownRef}
      composeDirtyRef={composeDirtyRef}
      composeEditorInitRef={composeEditorInitRef}
      composeLastEditedRef={composeLastEditedRef}
      composeSessionVersionRef={composeSessionVersionRef}
      stripHtml={stripHtml}
      setComposeBody={setComposeBody}
      setComposeHtml={setComposeHtml}
      setComposeHtmlText={setComposeHtmlText}
      setComposeMarkdown={setComposeMarkdown}
      setComposeInviteEnabled={(enabled) => {
        setComposeIncludeInvite(enabled);
        if (!enabled) {
          setComposeInviteLocation("");
          setComposeInviteStart("");
          setComposeInviteEnd("");
          setComposeInviteAllDay(false);
          setComposeInviteRecurrenceRule("");
          composeDirtyRef.current = true;
          return;
        }
        const nextDraft = createDefaultComposeInviteDraft();
        setComposeInviteLocation(nextDraft.location ?? "");
        setComposeInviteStart(nextDraft.start);
        setComposeInviteEnd(nextDraft.end);
        setComposeInviteAllDay(nextDraft.allDay);
        setComposeInviteRecurrenceRule(nextDraft.recurrenceRule ?? "");
        composeDirtyRef.current = true;
      }}
      setComposeInviteLocation={(value) => {
        setComposeInviteLocation(value);
        composeDirtyRef.current = true;
      }}
      setComposeInviteStart={(value) => {
        setComposeInviteStart(value);
        composeDirtyRef.current = true;
      }}
      setComposeInviteEnd={(value) => {
        setComposeInviteEnd(value);
        composeDirtyRef.current = true;
      }}
      setComposeInviteAllDay={(value) => {
        setComposeInviteAllDay(value);
        composeDirtyRef.current = true;
      }}
      setComposeInviteRecurrenceRule={(value) => {
        setComposeInviteRecurrenceRule(value);
        composeDirtyRef.current = true;
      }}
      setComposeTab={setComposeTab}
      setComposeEditorReset={setComposeEditorReset}
      setComposeIncludeOriginal={setComposeIncludeOriginal}
      setComposeQuoteHtml={setComposeQuoteHtml}
      setComposeQuotedHtml={setComposeQuotedHtml}
      setComposeQuotedText={setComposeQuotedText}
      setComposeQuotedHtmlEdited={compose.setComposeQuotedHtmlEdited}
      setComposeQuotedParts={setComposeQuotedParts}
      setComposeStripImages={setComposeStripImages}
      setComposeSignatureId={setComposeSignatureId}
      setSignatureMenuOpen={setSignatureMenuOpen}
      applySignatureToCompose={applySignatureToCompose}
      handleInlineImage={handleInlineImage}
      handleComposeAttachmentPick={handleComposeAttachmentPick}
      removeComposeAttachment={removeComposeAttachment}
      retryComposeAttachmentLoad={retryComposeAttachmentLoad}
      pendingImageDrop={pendingImageDrop}
      setPendingImageDrop={setPendingImageDrop}
      addComposeFiles={addComposeFiles}
      addDroppedFiles={addDroppedFiles}
    />
  );

  const contextValue: ComposeContextValue = {
    composeOpen,
    composeView,
    composeMode,
    composeDraftId,
    composeTo,
    composeCc,
    composeBcc,
    composeSubject,
    composeShowBcc,
    composeOpenedAt,
    activeAccountId,
    fromValue,
    inReplyToMessage: composeReplyMessage,
    composeInviteDraft: currentComposeInviteDraft,
    composeFieldsReset: composeEditorReset,
    composeDragActive,
    composeSize,
    canSaveDraft: canSaveCurrentDraft,
    attachmentLoadState,
    draftSaving,
    draftSaveError,
    draftSavedAt,
    sendingMail,
    discardingDraft,
    handingOver,
    detachedWindow,
    composeModalRef,
    composeResizeRef,
    setComposeTo,
    setComposeCc,
    setComposeBcc,
    setComposeSubject,
    setComposeShowBcc,
    setComposeOpen,
    setComposeView,
    setComposeResizing,
    setComposeAttachments,
    popOutCompose,
    popInCompose,
    minimizeCompose,
    openComposeInNewWindow,
    closeDetachedCompose,
    handleSendMail,
    handleSaveDraft,
    handleDiscardDraft: handleDiscardDraftWithCancel,
    markComposeDirty,
    applyRecipientSelection,
    loadRecipientOptions,
    jumpToMessage: jumpToMessageFromModal,
    getComposeToken,
    formatRelativeTime,
    handleComposeDragEnter,
    handleComposeDragLeave,
    handleComposeDragOver,
    handleComposeDrop,
    composeMessageField,
    composeCardRef
  };

  // Inline card variant uses `jumpToMessage` (no view switch) while the modal
  // variant docks back into the thread view after jumping.
  const inlineContextValue: ComposeContextValue = { ...contextValue, jumpToMessage };

  useImperativeHandle(
    ref,
    () => ({
      renderInlineCard: (wrapperClassName?: string) => (
        <InlineComposeSlot
          wrapperClassName={wrapperClassName}
          setSlot={setInlineSlotEl}
          externalRef={composeCardRef}
        />
      ),
      resetSession: () => {
        // A mail of the previous account that is still loading must not open.
        const pending = composeInitRef.current;
        composeInitRef.current = { token: pending.token + 1, key: null, release: null };
        pending.release?.();
        resetComposeSession(composeRef.current);
        resetComposeTranslation();
      },
      leaveOpenMail,
      openCompose,
      openDetachedCompose,
      setComposeView
    })
  );

  return (
    <ComposeContextProvider value={contextValue}>
      <ComposeModal open={showComposeModal} />
      <ComposeMinimized open={showComposeMinimized} />
      {inlineSlotEl &&
        createPortal(
          <ComposeContextProvider value={inlineContextValue}>
            <ComposeInlineCard />
          </ComposeContextProvider>,
          inlineSlotEl
        )}
    </ComposeContextProvider>
  );
}

function InlineComposeSlot({
  wrapperClassName,
  setSlot,
  externalRef
}: {
  wrapperClassName?: string;
  setSlot: (el: HTMLDivElement | null) => void;
  externalRef: React.MutableRefObject<HTMLDivElement | null>;
}) {
  const setRef = useCallback(
    (el: HTMLDivElement | null) => {
      externalRef.current = el;
      setSlot(el);
    },
    [externalRef, setSlot]
  );
  return <div ref={setRef} className={wrapperClassName} />;
}

const ComposeOrchestrator = forwardRef<ComposeOrchestratorHandle, ComposeOrchestratorProps>(
  ComposeOrchestratorImpl
);
ComposeOrchestrator.displayName = "ComposeOrchestrator";

export default ComposeOrchestrator;
