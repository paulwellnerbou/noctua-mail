import type { Attachment } from "@/lib/data";
import { hasComposeInviteDraftContent, normalizeComposeInviteDraft, type ComposeInviteDraft } from "@/lib/composeInvite";
import type { ComposePayload } from "./composeContentBuilder";
import type { ComposeReplyHeaders, DraftSavePayload } from "./composeTypes";

type DraftEnvelopeFields = {
  to: string;
  cc: string;
  bcc: string;
  subject: string;
};

type DraftHashInput = DraftEnvelopeFields & {
  text: string;
  html: string | undefined;
  attachments: Attachment[];
  invite?: ComposeInviteDraft | null;
};

type DraftChangeStateInput = DraftHashInput & {
  draftId?: string | null;
  lastSavedHash: string;
};

type DraftPayloadInput = DraftEnvelopeFields & {
  composeQuotedHtmlEdited: boolean;
  composeReplyHeaders: ComposeReplyHeaders | null;
  invite?: ComposeInviteDraft | null;
};

function buildAttachmentHash(attachments: Attachment[]): string {
  return attachments
    .map((att) => `${att.filename}:${att.size}:${att.inline ? "1" : "0"}:${att.cid ?? ""}`)
    .join("|");
}

/** How long a mail that is handed over waits for its save, on top of the time its upload may take. */
export const HANDOFF_SAVE_LIMIT_MS = 30_000;

// 100 kB/s, a slow uplink.
const UPLOAD_MS_PER_BYTE = 0.01;

function draftSaveBytes(payload: DraftSavePayload) {
  const attachments = payload.attachments ?? [];
  return (
    payload.text.length +
    (payload.html?.length ?? 0) +
    (payload.markdown?.length ?? 0) +
    attachments.reduce((sum, attachment) => sum + (attachment.dataUrl?.length ?? 0), 0)
  );
}

/** How long the upload of draft saves may take: each carries its attachments' bytes. */
export function uploadAllowanceMs(saves: Array<DraftSavePayload | null | undefined>) {
  const bytes = saves.reduce((sum, save) => sum + (save ? draftSaveBytes(save) : 0), 0);
  return Math.round(bytes * UPLOAD_MS_PER_BYTE);
}

/** False when `work` is still running after `limitMs`; it runs on then. */
export async function settlesWithin(work: Promise<unknown>, limitMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), limitMs);
  });
  try {
    return await Promise.race([work.then(() => true as const), limit]);
  } finally {
    clearTimeout(timer);
  }
}

export function computeDraftHash(input: DraftHashInput): string {
  return JSON.stringify({
    to: input.to,
    cc: input.cc,
    bcc: input.bcc,
    subject: input.subject,
    text: input.text,
    html: input.html ?? "",
    attachments: buildAttachmentHash(input.attachments),
    invite: normalizeComposeInviteDraft(input.invite)
  });
}

export function hasDraftContent(input: DraftHashInput): boolean {
  return [input.to, input.cc, input.bcc, input.subject, input.text, input.html ?? ""].some(
    (value) => value.trim().length > 0
  ) || input.attachments.length > 0 || hasComposeInviteDraftContent(input.invite);
}

export function getDraftChangeState(input: DraftChangeStateInput) {
  const hash = computeDraftHash(input);
  const hasContent = hasDraftContent(input);
  const hasUnsavedChanges = hash !== input.lastSavedHash;
  return {
    hash,
    hasContent,
    hasUnsavedChanges,
    canAutoSave: hasContent && hasUnsavedChanges,
    canManualSave: hasUnsavedChanges && (hasContent || Boolean(input.draftId))
  };
}

export function buildDraftSavePayload(
  input: DraftPayloadInput,
  composePayload: ComposePayload,
  options?: { preserveUndefinedHtml?: boolean }
): DraftSavePayload {
  const replyHeaders = input.composeReplyHeaders;
  const html =
    options?.preserveUndefinedHtml && composePayload.html === undefined
      ? undefined
      : (composePayload.html ?? "");
  return {
    to: input.to,
    cc: input.cc,
    bcc: input.bcc,
    subject: input.subject,
    text: composePayload.text,
    html,
    composeFormat: composePayload.composeFormat,
    quotedHtmlEdited: input.composeQuotedHtmlEdited,
    inReplyTo: replyHeaders?.inReplyTo,
    references: replyHeaders?.references,
    xForwardedMessageId: replyHeaders?.xForwardedMessageId,
    invite: normalizeComposeInviteDraft(input.invite) ?? undefined,
    attachments: composePayload.attachments
  };
}
