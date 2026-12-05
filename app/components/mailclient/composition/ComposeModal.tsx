import { Dock, ExternalLink, X } from "lucide-react";
import { MinusIcon } from "@radix-ui/react-icons";
import ComposeFields from "./ComposeFields";
import ComposeActions from "./ComposeActions";
import { Heading, Text } from "@radix-ui/themes";
import { useComposeContext } from "./ComposeContext";
import styles from "./Compose.module.css";
import TooltipIconButton from "@/app/components/TooltipIconButton";

type ComposeModalProps = {
  open: boolean;
};

export default function ComposeModal({ open }: ComposeModalProps) {
  const {
    composeMode,
    composeTo,
    composeCc,
    composeBcc,
    composeSubject,
    composeShowBcc,
    composeOpenedAt,
    activeAccountId,
    composeDraftId,
    composeOpen,
    composeFieldsReset,
    canSaveDraft,
    attachmentLoadState,
    draftSaving,
    draftSaveError,
    draftSavedAt,
    sendingMail,
    discardingDraft,
    composeDragActive,
    detachedWindow,
    fromValue,
    composeSize,
    inReplyToMessage,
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
    handleSendMail,
    handleDiscardDraft,
    handleSaveDraft,
    applyRecipientSelection,
    loadRecipientOptions,
    markComposeDirty,
    popInCompose,
    minimizeCompose,
    openComposeInNewWindow,
    closeDetachedCompose,
    handingOver,
    jumpToMessage,
    getComposeToken,
    formatRelativeTime,
    handleComposeDragEnter,
    handleComposeDragLeave,
    handleComposeDragOver,
    handleComposeDrop,
    composeMessageField
  } = useComposeContext();

  if (!open) return null;

  const composeTitle =
    composeMode === "edit"
      ? "Edit draft"
      : composeMode === "editAsNew"
        ? "Edit as New"
        : composeMode === "reply"
          ? "Reply"
          : composeMode === "replyAll"
            ? "Reply All"
            : composeMode === "forward"
              ? "Forward"
              : "New message";

  return (
    <div
      className="modal-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget && !handingOver) {
          if (detachedWindow) {
            setComposeView("inline");
            return;
          }
          setComposeOpen(false);
          setComposeView("inline");
        }
      }}
    >
      <div
        className={`${styles.composeModal} ${discardingDraft || handingOver ? styles.disabled : ""} ${
          composeDragActive ? styles.composeDropActive : ""
        }`}
        inert={handingOver}
        ref={composeModalRef}
        style={{
          width: composeSize.width,
          height: composeSize.height ?? "85vh"
        }}
        onClick={(event) => event.stopPropagation()}
        onDragEnter={handleComposeDragEnter}
        onDragLeave={handleComposeDragLeave}
        onDragOver={handleComposeDragOver}
        onDrop={handleComposeDrop}
      >
        <div className={styles.composeHeader}>
          <div>
            <Heading size="5" weight="bold" className={styles.composeTitle}>
              {composeTitle}
            </Heading>
            <Text size="2" color="gray" className={styles.composeSubtitle}>
              From {fromValue}
            </Text>
          </div>
          <div className={styles.composeHeaderActions}>
            <TooltipIconButton
              variant="ghost"
              size="2"
              tooltip="Dock in thread view"
              onClick={popInCompose}
              disabled={handingOver || sendingMail || discardingDraft}
            >
              <Dock size={16} />
            </TooltipIconButton>
            {!detachedWindow && (
              <>
                <TooltipIconButton
                  variant="ghost"
                  size="2"
                  tooltip="Open in new window"
                  aria-label="Open composer in new window"
                  onClick={openComposeInNewWindow}
                  disabled={handingOver || sendingMail || discardingDraft}
                >
                  <ExternalLink size={16} />
                </TooltipIconButton>
                <TooltipIconButton
                  variant="ghost"
                  size="2"
                  tooltip="Minimize composer"
                  onClick={minimizeCompose}
                  disabled={handingOver}
                >
                  <MinusIcon width={16} height={16} />
                </TooltipIconButton>
              </>
            )}
            <TooltipIconButton
              variant="ghost"
              size="2"
              tooltip="Close composer"
              disabled={handingOver}
              onClick={() => {
                if (detachedWindow) {
                  setComposeView("inline");
                  return;
                }
                setComposeOpen(false);
                setComposeView("inline");
              }}
            >
              <X size={16} />
            </TooltipIconButton>
          </div>
        </div>
        <div className={styles.composeBody}>
          <ComposeFields
            key={`modal-fields-${composeFieldsReset}`}
            variant="modal"
            composeSubject={composeSubject}
            composeTo={composeTo}
            composeCc={composeCc}
            composeBcc={composeBcc}
            composeShowBcc={composeShowBcc}
            composeOpenedAt={composeOpenedAt}
            activeAccountId={activeAccountId}
            inReplyToMessage={inReplyToMessage}
            onJumpToMessage={jumpToMessage}
            setComposeSubject={setComposeSubject}
            setComposeTo={setComposeTo}
            setComposeCc={setComposeCc}
            setComposeBcc={setComposeBcc}
            setComposeShowBcc={setComposeShowBcc}
            applyRecipientSelection={applyRecipientSelection}
            loadRecipientOptions={loadRecipientOptions}
            getComposeToken={getComposeToken}
            markComposeDirty={markComposeDirty}
          />
          {composeMessageField}
        </div>
        <ComposeActions
          composeDraftId={composeDraftId}
          composeOpen={composeOpen}
          canSaveDraft={canSaveDraft}
          draftSaving={draftSaving}
          draftSaveError={draftSaveError}
          draftSavedAt={draftSavedAt}
          sendingMail={sendingMail}
          discardingDraft={discardingDraft}
          busy={handingOver}
          attachmentLoadState={attachmentLoadState}
          handleDiscardDraft={handleDiscardDraft}
          handleSaveDraft={handleSaveDraft}
          handleCancel={() => {
            if (detachedWindow) {
              closeDetachedCompose();
              return;
            }
            setComposeOpen(false);
            setComposeView("inline");
          }}
          handleSendMail={handleSendMail}
          formatRelativeTime={formatRelativeTime}
        />
        <div
          className={styles.composeResizer}
          onPointerDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            try {
              event.currentTarget.setPointerCapture(event.pointerId);
            } catch {
              // ignore if capture fails
            }
            const rect = composeModalRef.current?.getBoundingClientRect();
            const startWidth = rect?.width ?? composeSize.width;
            const startHeight = rect?.height ?? (composeSize.height ?? window.innerHeight * 0.85);
            composeResizeRef.current = {
              startX: event.clientX,
              startY: event.clientY,
              startWidth,
              startHeight
            };
            setComposeResizing(true);
          }}
        />
      </div>
    </div>
  );
}
