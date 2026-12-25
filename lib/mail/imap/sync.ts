// IMAP sync machinery: batched account/folder sync, single-message sync,
// new-sync planning, and stored-copy verification.
//
// Public surface:
//   - planImapNewSyncFolders + NewSyncFolderDecision
//   - syncImapAccountBatched + ImapSyncBatch
//   - syncImapMessage
//   - findMissingStoredMailboxCopies + StoredMailboxCopyCandidate
// The remaining private helpers (range resolution, lightweight/full message
// parsing, category classification, watermark maintenance) stay co-located
// with their callers in this file.

import { decodeHTMLStrict } from "entities";
import type { Account, Folder, Message } from "@/lib/data";
import {
  getCategoryLinearModel,
  getFolders,
  getLatestMessageUid,
  getMailboxState,
  hasPendingMovesForFolder,
  saveMailboxState
} from "@/lib/db";
import { isCalendarAttachment, withCalendarInviteFlag } from "@/lib/messageFlags";
import { parseIcsInvite } from "@/lib/calendar";
import { mergeAttachmentMetadataFromParsedAttachments } from "@/lib/mail/attachmentFromSource";
import {
  classifyCategoryFromMetadata,
  getCategorizationConfig,
  parseMailForCategorization,
  type CategoryLinearModel
} from "@/lib/mail/categorization";
import { htmlMailToText } from "@/lib/mail/htmlMailToText";
import { buildImapMessageRowId } from "@/lib/messageIds";
import { RECENT_SYNC_WINDOW_MS } from "@/lib/syncPolicy";
import { getImapLogger, logImapOp } from "@/lib/mail/imapLogger";
import { ImapFlow } from "imapflow";
import {
  buildFolderId,
  buildLogContext,
  mailboxPathFromFolderId,
  normalizeImapInternalDate,
  toFiniteNumber,
  type ImapBodyStructure,
  type ImapEnvelope,
  type ImapParsedMessage
} from "./_shared";
import {
  acquirePooledImapClient,
  releasePooledImapClient,
  withPooledImapClient
} from "./connectionPool";
import {
  buildFolderSpecialUseByPath,
  mapImapFolders,
  resolveFolderSpecialUse
} from "./mailbox";
import {
  extractMessageStructureMetadata,
  formatEnvelopeAddresses,
  getHeaderValue,
  normalizeEnvelopeHeaderId,
  parseHeaderMap,
  parseHeaderMessageIdList,
  resolveEnvelopeAddressEmail,
  resolveEnvelopeInReplyTo,
  resolveHeaderDate,
  resolveHeaderInReplyTo
} from "./parser";

export type NewSyncFolderDecision = {
  folderId: string;
  mailboxPath: string;
  uidNext: number | null;
  /** There is no new mail to load. */
  skip: boolean;
  /** Mail the folder already held is not stored; a "repair" sync loads it. */
  missesOlderMail: boolean;
  reason:
    | "no-new-uids"
    | "has-new-uids"
    | "missing-uid-next"
    | "status-error";
};

async function readImapBinaryPart(
  client: ImapFlow,
  uid: number,
  partKey?: string,
  maxBytes = 1024 * 1024
) {
  if (!partKey) return null;
  try {
    const downloaded = await client.download(String(uid), partKey, {
      uid: true,
      maxBytes
    });
    if (!downloaded?.content) return null;
    const chunks: Buffer[] = [];
    for await (const chunk of downloaded.content) {
      if (Buffer.isBuffer(chunk)) {
        chunks.push(chunk);
      } else if (chunk instanceof Uint8Array) {
        chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      } else {
        chunks.push(Buffer.from(String(chunk)));
      }
    }
    return Buffer.concat(chunks);
  } catch {
    return null;
  }
}

async function resolveAttachmentsForNewMode(
  client: ImapFlow,
  uid: number,
  bodyStructure: ImapBodyStructure | undefined,
  account: Account
) {
  const { attachments } = extractMessageStructureMetadata(account, uid, bodyStructure);
  if (attachments.length === 0) return [];
  const calendarContentByAttachmentId = new Map<string, Buffer>();
  for (const attachment of attachments) {
    if (!isCalendarAttachment(attachment as any)) continue;
    const content = await readImapBinaryPart(client, uid, attachment.partKey, 512 * 1024);
    if (content) {
      calendarContentByAttachmentId.set(attachment.id, content);
    }
  }
  return attachments.map((attachment) => {
    const { partKey, ...rest } = attachment;
    const content = calendarContentByAttachmentId.get(attachment.id);
    if (!content) return rest;
    return { ...rest, content };
  });
}

async function readImapTextPart(
  client: ImapFlow,
  uid: number,
  partKey?: string
) {
  if (!partKey) return undefined;
  try {
    const downloaded = await client.download(String(uid), partKey, {
      uid: true,
      maxBytes: 5 * 1024 * 1024
    });
    if (!downloaded?.content) return undefined;
    const chunks: Buffer[] = [];
    for await (const chunk of downloaded.content) {
      if (Buffer.isBuffer(chunk)) {
        chunks.push(chunk);
      } else if (chunk instanceof Uint8Array) {
        chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      } else {
        chunks.push(Buffer.from(String(chunk)));
      }
    }
    return Buffer.concat(chunks).toString("utf8");
  } catch {
    return undefined;
  }
}

const invisiblePreviewCharsPattern = /[\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0]/g;
const unicodeSpacePattern = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

const normalizePreviewWhitespace = (value: string) =>
  value
    .replace(unicodeSpacePattern, " ")
    .replace(invisiblePreviewCharsPattern, "")
    .replace(/\s+/g, " ")
    .trim();

function pickReplyTo(parsedSource: unknown, headerReplyTo: string | undefined) {
  const parsed = (parsedSource as { replyTo?: { text?: string } }).replyTo?.text;
  const parsedTrimmed = typeof parsed === "string" ? parsed.trim() : "";
  return parsedTrimmed || headerReplyTo?.trim() || undefined;
}

function deriveFlagState(flags: string[]) {
  const hasFlag = (flag: string) =>
    flags.some((value) => value.toLowerCase() === flag.toLowerCase());
  const seen = hasFlag("\\Seen");
  const answered = hasFlag("\\Answered");
  const flagged = hasFlag("\\Flagged");
  const deleted = hasFlag("\\Deleted");
  const draft = hasFlag("\\Draft");
  const recent = hasFlag("\\Recent");
  return {
    seen,
    answered,
    flagged,
    deleted,
    draft,
    recent,
    unread: !seen
  };
}

function classifyImapMessageCategory(params: {
  account: Account;
  mailboxPath: string;
  folderSpecialUse?: string | null;
  envelope?: ImapEnvelope;
  headers: Map<string, string[]>;
  attachments: Array<{ filename: string }>;
  linearModel?: CategoryLinearModel | null;
}) {
  const { account, mailboxPath, folderSpecialUse, envelope, headers, attachments, linearModel } = params;
  const headerToClassificationMap = new Map<string, string | string[]>();
  headers.forEach((values, key) => {
    headerToClassificationMap.set(key, values.length <= 1 ? values[0] ?? "" : values);
  });
  const firstFromAddress = envelope?.from?.[0];
  const fromAddressValue =
    resolveEnvelopeAddressEmail(firstFromAddress) ||
    (() => {
      const emailMatch = (formatEnvelopeAddresses(envelope?.from) || account.email).match(/<([^>]+)>/);
      return emailMatch?.[1] ?? account.email;
    })();
  const classification = classifyCategoryFromMetadata({
    subject: envelope?.subject?.trim() || getHeaderValue(headers, "subject") || "(no subject)",
    from: {
      address: fromAddressValue,
      name: firstFromAddress?.name ?? undefined
    },
    attachments,
    headers: headerToClassificationMap as Map<string, unknown>,
  }, {
    config: getCategorizationConfig(),
    linearModel: linearModel ?? null,
    context: {
      accountEmail: account.email,
      mailboxPath,
      folderSpecialUse
    }
  });
  return {
    category: classification.category,
    categoryScore: classification.confidence,
    categorySignals: classification.signals
  };
}

function mergeAttachmentContentForNewMode(
  attachments: Message["attachments"],
  attachmentsWithContent: Message["attachments"]
) {
  const contentById = new Map<string, Buffer | Uint8Array | ArrayBuffer>();
  (attachmentsWithContent ?? []).forEach((attachment) => {
    const candidate = attachment as {
      id: string;
      content?: Buffer | Uint8Array | ArrayBuffer | null;
    };
    if (candidate?.content) {
      contentById.set(attachment.id, candidate.content);
    }
  });
  if (contentById.size === 0) {
    return attachments;
  }
  return (attachments ?? []).map((attachment) => {
    const content = contentById.get(attachment.id);
    if (!content) return attachment;
    return {
      ...attachment,
      content
    } as any;
  });
}

type CalendarAttachmentCandidate = {
  filename?: string | null;
  contentType?: string | null;
  content?: Buffer | Uint8Array | ArrayBuffer | null;
  dataUrl?: string | null;
};

function resolveCalendarAttachmentBuffer(candidate?: CalendarAttachmentCandidate | null) {
  const content = candidate?.content;
  if (Buffer.isBuffer(content)) return content;
  if (content instanceof Uint8Array) {
    return Buffer.from(content.buffer, content.byteOffset, content.byteLength);
  }
  if (content instanceof ArrayBuffer) return Buffer.from(content);
  const dataUrl = candidate?.dataUrl?.trim();
  if (!dataUrl || !dataUrl.startsWith("data:")) return null;
  const commaIndex = dataUrl.indexOf(",");
  if (commaIndex < 0) return null;
  const header = dataUrl.slice(0, commaIndex).toLowerCase();
  const payload = dataUrl.slice(commaIndex + 1);
  if (header.includes(";base64")) {
    try {
      return Buffer.from(payload, "base64");
    } catch {
      return null;
    }
  }
  try {
    return Buffer.from(decodeURIComponent(payload), "utf8");
  } catch {
    return Buffer.from(payload, "utf8");
  }
}

function collectCalendarEventUidsFromAttachments(
  attachments: CalendarAttachmentCandidate[] | undefined
) {
  if (!attachments || attachments.length === 0) return undefined;
  const eventUids = new Set<string>();
  attachments.forEach((attachment) => {
    if (!isCalendarAttachment(attachment as any)) return;
    const content = resolveCalendarAttachmentBuffer(attachment);
    if (!content) return;
    const parsed = parseIcsInvite(content.toString("utf8"));
    parsed.events.forEach((event) => {
      const uid = event.uid?.trim().toLowerCase();
      if (uid) {
        eventUids.add(uid);
      }
    });
  });
  return eventUids.size > 0 ? Array.from(eventUids) : undefined;
}

function buildLightweightImapMessage(params: {
  account: Account;
  mailboxToOpen: string;
  folderSpecialUse?: string | null;
  uid: number;
  flags?: Set<string> | string[];
  envelope?: ImapEnvelope;
  internalDate?: Date | string | null;
  attachments?: Message["attachments"];
  headers?: Buffer;
  linearModel?: CategoryLinearModel | null;
}) {
  const {
    account,
    mailboxToOpen,
    folderSpecialUse,
    uid,
    flags,
    envelope,
    internalDate,
    attachments = [],
    headers: rawHeaders,
    linearModel
  } = params;
  const flagList = Array.isArray(flags) ? flags : flags ? Array.from(flags) : [];
  const messageId = normalizeEnvelopeHeaderId(envelope?.messageId) ?? `imap-msg-${uid}`;
  const inReplyTo = resolveEnvelopeInReplyTo(envelope);
  const envelopeDateMs =
    envelope?.date instanceof Date && Number.isFinite(envelope.date.getTime())
      ? envelope.date.getTime()
      : null;
  const normalizedInternalDate = normalizeImapInternalDate(internalDate);
  const internalDateMs = normalizedInternalDate?.getTime() ?? null;
  const dateValue = envelopeDateMs ?? internalDateMs ?? Date.now();
  const messageFlags = withCalendarInviteFlag(flagList, {
    attachments,
    textBody: "",
    htmlBody: undefined
  });
  const { seen, answered, flagged, deleted, draft, recent, unread } = deriveFlagState(flagList);
  const from = formatEnvelopeAddresses(envelope?.from) || account.email;
  const to = formatEnvelopeAddresses(envelope?.to);
  const cc = formatEnvelopeAddresses(envelope?.cc);
  const bcc = formatEnvelopeAddresses(envelope?.bcc);
  const headers = parseHeaderMap(rawHeaders);
  const replyTo = getHeaderValue(headers, "reply-to")?.trim() || undefined;
  const unsubParts: string[] = [];
  const listUnsubVal = getHeaderValue(headers, "list-unsubscribe");
  const listUnsubPostVal = getHeaderValue(headers, "list-unsubscribe-post");
  const listIdVal = getHeaderValue(headers, "list-id");
  if (listUnsubVal) unsubParts.push(`List-Unsubscribe: ${listUnsubVal}`);
  if (listUnsubPostVal) unsubParts.push(`List-Unsubscribe-Post: ${listUnsubPostVal}`);
  if (listIdVal) unsubParts.push(`List-Id: ${listIdVal}`);
  const listUnsubscribe = unsubParts.length > 0 ? unsubParts.join("\n") : null;
  const calendarEventUids = collectCalendarEventUidsFromAttachments(
    attachments as CalendarAttachmentCandidate[]
  );
  const classification = classifyImapMessageCategory({
    account,
    mailboxPath: mailboxToOpen,
    folderSpecialUse,
    envelope,
    headers,
    attachments: attachments.map((attachment) => ({ filename: attachment.filename })),
    linearModel
  });

  return {
    id: buildImapMessageRowId(messageId, {
      dateValue,
      from,
      to,
      subject: envelope?.subject ?? "",
      inReplyTo
    }),
    threadId: inReplyTo ?? messageId ?? `imap-thread-${uid}`,
    messageId,
    inReplyTo,
    references: undefined,
    xForwardedMessageId: undefined,
    subject: envelope?.subject?.trim() || "(no subject)",
    from,
    replyTo,
    to,
    cc,
    bcc,
    preview: "",
    date: new Date(dateValue).toLocaleString(),
    dateValue,
    folderId: buildFolderId(account.id, mailboxToOpen),
    accountId: account.id,
    mailboxPath: mailboxToOpen,
    imapUid: uid,
    body: "",
    htmlBody: undefined,
    priority: undefined,
    source: undefined,
    hasSource: false,
    attachments,
    flags: messageFlags,
    seen,
    answered,
    flagged,
    deleted,
    draft,
    recent,
    unread,
    category: classification.category,
    categoryScore: classification.categoryScore,
    categorySignals: classification.categorySignals,
    listUnsubscribe,
    listId: listIdVal ?? null,
    calendarEventUids
  } as Message;
}

async function parseImapMessage(
  account: Account,
  mailboxToOpen: string,
  message: ImapParsedMessage,
  client: ImapFlow,
  linearModel?: CategoryLinearModel | null,
  folderSpecialUse?: string | null
) {
  const flags = message.flags ? Array.from(message.flags) : [];
  const { seen, answered, flagged, deleted, draft, recent, unread } = deriveFlagState(flags);
  const envelope = message.envelope;
  const headers = parseHeaderMap(message.headers);
  let {
    attachments
  } = extractMessageStructureMetadata(account, message.uid, message.bodyStructure);
  const parsedSource = await parseMailForCategorization(message.source);
  attachments = mergeAttachmentMetadataFromParsedAttachments(
    attachments,
    (parsedSource.attachments ?? []) as Array<{
      filename?: string | null;
      contentType?: string | null;
      contentId?: string | null;
      cid?: string | null;
      content?: Buffer | Uint8Array | ArrayBuffer | null;
      dataUrl?: string | null;
    }>
  );
  const calendarEventUids = collectCalendarEventUidsFromAttachments(
    parsedSource.attachments as CalendarAttachmentCandidate[]
  );
  const body = typeof parsedSource.text === "string" ? parsedSource.text : "";
  const htmlBody =
    typeof parsedSource.html === "string"
      ? parsedSource.html
      : Buffer.isBuffer(parsedSource.html)
        ? parsedSource.html.toString("utf8")
        : undefined;
  const normalizePriority = (value?: string) => {
    if (!value) return undefined;
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const lower = trimmed.toLowerCase();
    const numeric = Number.parseInt(trimmed, 10);
    if (!Number.isNaN(numeric)) {
      if (numeric <= 2) return "High";
      if (numeric === 3) return "Normal";
      if (numeric >= 4) return "Low";
    }
    if (lower.includes("high") || lower.includes("urgent")) return "High";
    if (lower.includes("low") || lower.includes("non-urgent")) return "Low";
    if (lower.includes("normal")) return "Normal";
    return trimmed;
  };
  const headerValue = (key: string) => getHeaderValue(headers, key);
  const priority =
    normalizePriority(headerValue("priority")) ??
    normalizePriority(headerValue("x-priority")) ??
    normalizePriority(headerValue("importance"));
  const envelopeDate =
    envelope?.date instanceof Date && !Number.isNaN(envelope.date.getTime()) ? envelope.date : undefined;
  const internalDate = normalizeImapInternalDate(message.internalDate);
  const resolvedDate =
    envelopeDate ??
    internalDate ??
    resolveHeaderDate(headers) ??
    new Date();
  const dateValue = resolvedDate.getTime();
  const date = new Date(dateValue).toLocaleString();
  const htmlToText = (value: string) => normalizePreviewWhitespace(htmlMailToText(value));
  const buildPreview = (value: string) => {
    const baseValue = /<[^>]+>/i.test(value) ? htmlToText(value) : value;
    const normalized = normalizePreviewWhitespace(decodeHTMLStrict(baseValue));
    if (!normalized) return "";
    let cleaned = normalized
      .replace(/\[https?:\/\/[^\]]+\]/gi, " ")
      .replace(/\{https?:\/\/[^}]+\}/gi, " ")
      .replace(/\[[^\]]+\]\((https?:\/\/|mailto:)[^)]+\)/gi, " ")
      .replace(/https?:\/\/\S+/gi, " ")
      .replace(/_{4,}/g, " ")
      .replace(/-{4,}/g, " ")
      .replace(/={4,}/g, " ")
      .replace(/~{4,}/g, " ")
      .replace(/\s+/g, " ");
    cleaned = cleaned.replace(/^[\[\]{}()]+/, "").trim();
    const previewText = cleaned || normalized;
    return previewText.slice(0, 120);
  };
  const hasQpArtifacts = /=([0-9A-F]{2})/i.test(body);
  const hasTextBody = body.trim().length > 0;
  const previewSource =
    htmlBody && (hasQpArtifacts || !hasTextBody) ? htmlToText(htmlBody) : body;
  const preview = buildPreview(previewSource);
  const source = message.source.toString();
  const referencesArray = parseHeaderMessageIdList(getHeaderValue(headers, "references"));
  const xForwardedMessageId = headerValue("x-forwarded-message-id");
  const envelopeInReplyTo = resolveEnvelopeInReplyTo(envelope);
  const headerInReplyTo = resolveHeaderInReplyTo(headers);
  const inReplyTo = envelopeInReplyTo ?? headerInReplyTo;
  const envelopeMessageId = normalizeEnvelopeHeaderId(envelope?.messageId);
  const headerMessageId = normalizeEnvelopeHeaderId(headerValue("message-id"));
  const internalMessageId = `imap-msg-${message.uid}`;
  const messageId = envelopeMessageId ?? headerMessageId ?? internalMessageId;
  const messageFlags = withCalendarInviteFlag(flags, {
    attachments,
    textBody: body,
    htmlBody,
    headerValues: [
      headerValue("content-type"),
      headerValue("content-class"),
      headerValue("method"),
      headerValue("x-ms-exchange-calendar-series-id"),
      headerValue("x-ms-exchange-calendar-series-instance-id")
    ]
  });

  const unsubParts: string[] = [];
  const listUnsubVal = headerValue("list-unsubscribe");
  const listUnsubPostVal = headerValue("list-unsubscribe-post");
  const listIdVal = headerValue("list-id");
  if (listUnsubVal) unsubParts.push(`List-Unsubscribe: ${listUnsubVal}`);
  if (listUnsubPostVal) unsubParts.push(`List-Unsubscribe-Post: ${listUnsubPostVal}`);
  if (listIdVal) unsubParts.push(`List-Id: ${listIdVal}`);
  const listUnsubscribe = unsubParts.length > 0 ? unsubParts.join("\n") : null;

  const classification = classifyImapMessageCategory({
    account,
    mailboxPath: mailboxToOpen,
    folderSpecialUse,
    envelope,
    headers,
    attachments: attachments.map((attachment) => ({ filename: attachment.filename })),
    linearModel: linearModel ?? null
  });

  return {
    id: buildImapMessageRowId(messageId, {
      dateValue,
      from: formatEnvelopeAddresses(envelope?.from) || account.email,
      to: formatEnvelopeAddresses(envelope?.to),
      subject: envelope?.subject?.trim() || headerValue("subject") || "(no subject)",
      inReplyTo
    }),
    threadId: inReplyTo ?? messageId ?? `imap-thread-${message.uid}`,
    messageId,
    inReplyTo: inReplyTo ?? undefined,
    references: referencesArray,
    xForwardedMessageId: xForwardedMessageId ?? undefined,
    subject: envelope?.subject?.trim() || headerValue("subject") || "(no subject)",
    from: formatEnvelopeAddresses(envelope?.from) || account.email,
    replyTo: pickReplyTo(parsedSource, headerValue("reply-to")),
    to: formatEnvelopeAddresses(envelope?.to),
    cc: formatEnvelopeAddresses(envelope?.cc),
    bcc: formatEnvelopeAddresses(envelope?.bcc),
    preview,
    date,
    dateValue,
    folderId: buildFolderId(account.id, mailboxToOpen),
    accountId: account.id,
    mailboxPath: mailboxToOpen,
    imapUid: message.uid,
    body,
    htmlBody,
    priority,
    source,
    hasSource: true,
    attachments,
    flags: messageFlags,
    seen,
    answered,
    flagged,
    deleted,
    draft,
    recent,
    unread,
    category: classification.category,
    categoryScore: classification.categoryScore,
    categorySignals: classification.categorySignals,
    listUnsubscribe,
    listId: listIdVal ?? null,
    calendarEventUids
  } as Message;
}

function logNewSyncDecision(params: {
  accountId: string;
  folder: string;
  uidNext: number | null;
  skip: boolean;
  missesOlderMail?: boolean;
  reason: NewSyncFolderDecision["reason"];
  startUid?: number | null;
  highestKnownUid?: number | null;
  latestUid?: number | null;
  mailboxStateHighestUid?: number | null;
  uidValidity?: string | number | null;
}) {
  const logger = getImapLogger();
  if (logger === false) return;
  logger.info?.({
    op: "sync-new-decision",
    account: params.accountId,
    folder: params.folder,
    uidNext: params.uidNext,
    skip: params.skip,
    missesOlderMail: params.missesOlderMail,
    reason: params.reason,
    startUid: params.startUid ?? null,
    highestKnownUid: params.highestKnownUid ?? null,
    latestUid: params.latestUid ?? null,
    mailboxStateHighestUid: params.mailboxStateHighestUid ?? null,
    uidValidity: params.uidValidity ?? null
  });
}

async function persistMailboxHighestUid(params: {
  account: Account;
  folderId: string;
  mailboxPath: string;
  highestUid: number | null;
  uidValidity: string | null;
}) {
  const storedState = await getMailboxState(params.account.id, params.folderId);
  // Loading only new mail leaves the other mail under its old UIDs, so a changed
  // uidValidity stays visible until a sync of the whole folder stores it.
  const nextUidValidity = storedState?.uidValidity ?? params.uidValidity;
  await saveMailboxState({
    accountId: params.account.id,
    folderId: params.folderId,
    mailboxPath: params.mailboxPath,
    uidValidity: nextUidValidity,
    highestModSeq: storedState?.highestModSeq ?? null,
    highestUid: params.highestUid,
    supportsQresync: storedState?.supportsQresync ?? null
  });
}

/**
 * Keeps mailbox_state.highestUid aligned with locally known progress without regressing
 * it based on the currently remaining rows in the folder. Messages can be moved or
 * deleted after sync, so MAX(imapUid) in the local folder rows is not a stable
 * incremental-sync watermark.
 */
async function validateAndFixMailboxHighestUid(
  account: Account,
  folderId: string,
  mailboxPath: string
): Promise<void> {
  const [mailboxState, actualLatestUid] = await Promise.all([
    getMailboxState(account.id, folderId),
    getLatestMessageUid(account.id, mailboxPath)
  ]);

  const stateHighestUid = mailboxState?.highestUid ?? null;

  if (stateHighestUid === null && actualLatestUid !== null) {
    await saveMailboxState({
      accountId: account.id,
      folderId,
      mailboxPath,
      uidValidity: mailboxState?.uidValidity ?? null,
      highestModSeq: mailboxState?.highestModSeq ?? null,
      highestUid: actualLatestUid,
      supportsQresync: mailboxState?.supportsQresync ?? null
    });
    const logger = getImapLogger();
    if (logger !== false) {
      logger.info?.({
        op: "backfill-highest-uid-from-local-db",
        accountId: account.id,
        folderId,
        mailboxPath,
        stateHighestUid: null,
        actualLatestUid
      });
    }
    return;
  }

  if (stateHighestUid !== null && (actualLatestUid === null || stateHighestUid > actualLatestUid)) {
    const logger = getImapLogger();
    if (logger !== false) {
      logger.info?.({
        op: "preserve-highest-uid-watermark",
        accountId: account.id,
        folderId,
        mailboxPath,
        stateHighestUid,
        actualLatestUid,
        gap:
          actualLatestUid === null
            ? null
            : stateHighestUid - actualLatestUid
      });
    }
  }
}

export async function planImapNewSyncFolders(
  account: Account,
  folderIds: string[],
  clientId?: string
): Promise<NewSyncFolderDecision[]> {
  const logContext = buildLogContext(account, clientId);
  const uniqueFolderIds = Array.from(new Set(folderIds.filter(Boolean)));
  if (uniqueFolderIds.length === 0) return [];

  // Validate and fix UID mismatches for all folders before planning
  for (const folderId of uniqueFolderIds) {
    const mailboxPath = mailboxPathFromFolderId(account.id, folderId);
    await validateAndFixMailboxHighestUid(account, folderId, mailboxPath);
  }

  const localCountByFolderId = new Map(
    (await getFolders(account.id)).map((folder) => [folder.id, folder.count])
  );

  return withPooledImapClient(account, logContext, async (client) => {
    const decisions: NewSyncFolderDecision[] = [];

    for (const folderId of uniqueFolderIds) {
      const mailboxPath = mailboxPathFromFolderId(account.id, folderId);
      try {
        const status = await logImapOp(
          "status",
          { mailbox: mailboxPath, ...logContext },
          () => client.status(mailboxPath, { messages: true, uidNext: true, uidValidity: true })
        );
        const uidNext = toFiniteNumber((status as { uidNext?: unknown })?.uidNext) ?? null;
        const remoteCount = toFiniteNumber((status as { messages?: unknown })?.messages) ?? null;
        const [latestUid, mailboxState] = await Promise.all([
          getLatestMessageUid(account.id, mailboxPath),
          getMailboxState(account.id, folderId)
        ]);
        const knownUidCandidates: number[] = [];
        if (typeof latestUid === "number" && Number.isFinite(latestUid)) {
          knownUidCandidates.push(latestUid);
        }
        if (
          typeof mailboxState?.highestUid === "number" &&
          Number.isFinite(mailboxState.highestUid)
        ) {
          knownUidCandidates.push(mailboxState.highestUid);
        }
        const highestKnownUid =
          knownUidCandidates.length > 0 ? Math.max(...knownUidCandidates) : null;

        let decision: NewSyncFolderDecision;
        if (uidNext === null) {
          decision = {
            folderId,
            mailboxPath,
            uidNext: null,
            skip: false,
            missesOlderMail: false,
            reason: "missing-uid-next"
          };
        } else {
          const startUid = highestKnownUid === null ? 1 : highestKnownUid + 1;
          // The watermark says nothing about gaps below it. Older mail is
          // missing if the server holds more messages than are stored here
          // and could have arrived above the watermark.
          const neverSynced = highestKnownUid === null;
          const maxNewCount = neverSynced ? 0 : Math.max(0, uidNext - startUid);
          const missesOlderMail =
            remoteCount !== null &&
            remoteCount > (localCountByFolderId.get(folderId) ?? 0) + maxNewCount &&
            !(await hasPendingMovesForFolder(account.id, folderId));
          const skip =
            remoteCount === 0 || uidNext <= startUid || (neverSynced && missesOlderMail);
          // Don't update highestUid during planning - only after actual sync
          // This prevents gaps when sync fails or is interrupted
          decision = {
            folderId,
            mailboxPath,
            uidNext,
            skip,
            missesOlderMail,
            reason: skip ? "no-new-uids" : "has-new-uids"
          };
        }
        logNewSyncDecision({
          accountId: account.id,
          folder: mailboxPath,
          uidNext: decision.uidNext,
          skip: decision.skip,
          missesOlderMail: decision.missesOlderMail,
          reason: decision.reason,
          startUid: highestKnownUid === null ? 1 : highestKnownUid + 1,
          highestKnownUid,
          latestUid,
          mailboxStateHighestUid: mailboxState?.highestUid ?? null,
          uidValidity:
            mailboxState?.uidValidity ??
            ((status as { uidValidity?: unknown })?.uidValidity as string | number | null | undefined) ??
            null
        });
        decisions.push(decision);
      } catch {
        const decision: NewSyncFolderDecision = {
          folderId,
          mailboxPath,
          uidNext: null,
          skip: false,
          missesOlderMail: false,
          reason: "status-error"
        };
        logNewSyncDecision({
          accountId: account.id,
          folder: mailboxPath,
          uidNext: decision.uidNext,
          skip: decision.skip,
          reason: decision.reason
        });
        decisions.push(decision);
      }
    }

    return decisions;
  });
}

type NewModeRangeDecision = {
  startUid: number;
  uidNext: number | null;
  skip: boolean;
  reason: NewSyncFolderDecision["reason"];
  highestKnownUid: number | null;
  latestUid: number | null;
  mailboxStateHighestUid: number | null;
};

type NewModeFetchedMessage = {
  uid: number;
  source?: Buffer;
  flags?: Set<string>;
  envelope?: ImapEnvelope;
  internalDate?: Date | string | null;
  bodyStructure?: ImapBodyStructure;
  headers?: Buffer;
};

const NEW_MODE_FETCH_QUERY = {
  source: true,
  envelope: true,
  flags: true,
  uid: true,
  internalDate: true,
  bodyStructure: true,
  headers: true
} as const;

function describeNewModeFetchRange(startUid: number, uidNext: number | null) {
  if (typeof uidNext === "number" && Number.isFinite(uidNext)) {
    return `${startUid}:${Math.max(startUid - 1, uidNext - 1)}`;
  }
  return `${startUid}:*`;
}

function mapNewModeFetchedMessage(raw: any, fallbackUid: number): NewModeFetchedMessage {
  const parsedUid = toFiniteNumber((raw as { uid?: unknown })?.uid);
  return {
    uid: parsedUid ?? fallbackUid,
    source: (raw as { source?: Buffer | undefined })?.source,
    flags: (raw as { flags?: Set<string> | undefined })?.flags,
    envelope: (raw as { envelope?: ImapEnvelope | undefined })?.envelope,
    internalDate: (raw as { internalDate?: Date | string | null })?.internalDate,
    bodyStructure: (raw as { bodyStructure?: ImapBodyStructure | undefined })?.bodyStructure,
    headers: (raw as { headers?: Buffer | undefined })?.headers
  };
}

async function* fetchNewModeMessages(
  client: ImapFlow,
  startUid: number,
  uidNext: number | null,
  explicitUids?: number[]
): AsyncGenerator<NewModeFetchedMessage> {
  const normalizedExplicitUids = Array.from(
    new Set((explicitUids ?? []).filter((uid) => Number.isFinite(uid) && uid > 0))
  ).sort((left, right) => left - right);
  if (normalizedExplicitUids.length > 0) {
    for (const uid of normalizedExplicitUids) {
      const message = await client.fetchOne(String(uid), NEW_MODE_FETCH_QUERY, { uid: true });
      if (!message) continue;
      yield mapNewModeFetchedMessage(message, uid);
    }
    return;
  }
  const mailboxExists = client.mailbox && client.mailbox.exists;
  if (typeof mailboxExists === "number" && mailboxExists <= 0) {
    return;
  }
  if (typeof uidNext === "number" && Number.isFinite(uidNext)) {
    const endUid = Math.max(startUid - 1, uidNext - 1);
    for (let uid = startUid; uid <= endUid; uid += 1) {
      const message = await client.fetchOne(String(uid), NEW_MODE_FETCH_QUERY, { uid: true });
      if (!message) continue;
      yield mapNewModeFetchedMessage(message, uid);
    }
    return;
  }

  for await (const message of client.fetch({ uid: `${startUid}:*` }, NEW_MODE_FETCH_QUERY)) {
    yield mapNewModeFetchedMessage(message, message.uid);
  }
}

async function resolveNewModeRange(params: {
  account: Account;
  mailboxPath: string;
  mailboxUidNext?: number;
}) {
  const folderId = buildFolderId(params.account.id, params.mailboxPath);
  const [latestUid, mailboxState] = await Promise.all([
    getLatestMessageUid(params.account.id, params.mailboxPath),
    getMailboxState(params.account.id, folderId)
  ]);
  const knownUidCandidates: number[] = [];
  if (typeof latestUid === "number" && Number.isFinite(latestUid)) {
    knownUidCandidates.push(latestUid);
  }
  if (
    typeof mailboxState?.highestUid === "number" &&
    Number.isFinite(mailboxState.highestUid)
  ) {
    knownUidCandidates.push(mailboxState.highestUid);
  }
  const highestKnownUid = knownUidCandidates.length > 0 ? Math.max(...knownUidCandidates) : null;
  const uidNext = params.mailboxUidNext ?? null;
  const mailboxStateHighestUid =
    typeof mailboxState?.highestUid === "number" && Number.isFinite(mailboxState.highestUid)
      ? mailboxState.highestUid
      : null;

  const startUid = highestKnownUid === null ? 1 : highestKnownUid + 1;
  if (uidNext !== null && uidNext <= startUid) {
    // Don't update highestUid during range decision - only after actual sync
    // This prevents gaps when sync fails or is interrupted
    return {
      startUid,
      uidNext,
      skip: true,
      reason: "no-new-uids",
      highestKnownUid,
      latestUid,
      mailboxStateHighestUid
    } satisfies NewModeRangeDecision;
  }

  return {
    startUid,
    uidNext,
    skip: false,
    reason: uidNext === null ? "missing-uid-next" : "has-new-uids",
    highestKnownUid,
    latestUid,
    mailboxStateHighestUid
  } satisfies NewModeRangeDecision;
}

export type ImapSyncBatch = {
  messages: Message[];
  folders: Folder[];
  uidValidity: string | null;
  isLastBatch: boolean;
  batchNumber: number;
  totalProcessed: number;
  estimatedTotal?: number;
};

export type StoredMailboxCopyCandidate = {
  id: string;
  messageId?: string | null;
  mailboxPath: string;
  imapUid: number;
};

/**
 * Batched version of syncImapAccount that yields messages in chunks
 * to reduce memory usage during large folder syncs.
 * Processes messages in batches of 300 instead of loading all into memory.
 */
export async function* syncImapAccountBatched(
  account: Account,
  mailboxPath?: string,
  mode: "full" | "recent" | "new" = "recent",
  clientId?: string,
  batchSize = 300,
  options?: { resumeFromUid?: number; explicitUids?: number[] }
): AsyncGenerator<ImapSyncBatch> {
  const logContext = buildLogContext(account, clientId);
  // Use manual acquire + unconditional-evict release (not `withPooledImapClient`).
  // In an async generator's `finally`, we can't tell whether the consumer ran
  // to completion or broke out mid-stream — the early-exit path may leave the
  // connection in the middle of an IMAP FETCH stream, which is unsafe to
  // return to the pool. The batched-sync op is already long-running, so
  // forgoing pooling here costs little.
  const client = await acquirePooledImapClient(account, logContext);

  try {

  const folderList = await logImapOp("list", { ...logContext }, () => client.list());
  const folders: Folder[] = mapImapFolders(account, folderList);
  const folderSpecialUseByPath = buildFolderSpecialUseByPath(folderList as Array<{
    path?: string | null;
    specialUse?: string | null;
  }>);

  const mailboxToOpen = mailboxPath ?? "INBOX";
  const mailboxSpecialUse = resolveFolderSpecialUse(folderSpecialUseByPath, mailboxToOpen);
  const linearModel = await getCategoryLinearModel(account.id);
  const mailbox = await logImapOp("mailboxOpen", { mailbox: mailboxToOpen, ...logContext }, () =>
    client.mailboxOpen(mailboxToOpen)
  );
  const mailboxExistsRaw = (mailbox as { exists?: unknown })?.exists;
  const mailboxExists =
    typeof mailboxExistsRaw === "number" && Number.isFinite(mailboxExistsRaw)
      ? mailboxExistsRaw
      : undefined;
  const mailboxUidNext = toFiniteNumber((mailbox as { uidNext?: unknown })?.uidNext);
  const mailboxUidValidity = (mailbox as { uidValidity?: unknown })?.uidValidity;
  const uidValidity =
    mailboxUidValidity === undefined || mailboxUidValidity === null
      ? null
      : String(mailboxUidValidity);

  // Validate and fix any existing UID mismatches before syncing
  const folderId = buildFolderId(account.id, mailboxToOpen);
  await validateAndFixMailboxHighestUid(account, folderId, mailboxToOpen);

  const fetchQuery = {
    source: true,
    flags: true,
    envelope: true,
    internalDate: true,
    bodyStructure: true,
    headers: true
  } as const;
  let currentBatch: Message[] = [];
  let batchNumber = 0;
  let totalProcessed = 0;
  let estimatedTotal = mode === "full" ? mailboxExists : undefined;
  const progressEvery = Math.max(10, Math.floor(batchSize / 10));

  const flushBatch = (isLast: boolean) => {
    if (currentBatch.length === 0 && !isLast) return null;
    const batch: ImapSyncBatch = {
      messages: currentBatch,
      folders,
      uidValidity,
      isLastBatch: isLast,
      batchNumber: ++batchNumber,
      totalProcessed: totalProcessed,
      estimatedTotal
    };
    currentBatch = [];
    return batch;
  };

  const progressBatch = () => ({
    messages: [] as Message[],
    folders,
    uidValidity,
    isLastBatch: false,
    batchNumber,
    totalProcessed,
    estimatedTotal
  });

  // Emit an initial progress tick as soon as mailbox metadata is loaded.
  yield progressBatch();

  if (mode === "new") {
    const explicitUids = Array.from(
      new Set((options?.explicitUids ?? []).filter((uid) => Number.isFinite(uid) && uid > 0))
    ).sort((left, right) => left - right);
    const newRange = await resolveNewModeRange({
      account,
      mailboxPath: mailboxToOpen,
      mailboxUidNext
    });
    if (explicitUids.length > 0) {
      const logger = getImapLogger();
      if (logger !== false) {
        logger.info?.({
          op: "sync-new-explicit-uids",
          account: account.id,
          folder: mailboxToOpen,
          uidCount: explicitUids.length,
          uidSample: explicitUids.slice(0, 20),
          highestKnownUid: newRange.highestKnownUid,
          latestUid: newRange.latestUid,
          mailboxStateHighestUid: newRange.mailboxStateHighestUid
        });
      }
      estimatedTotal = explicitUids.length;
    } else {
      logNewSyncDecision({
        accountId: account.id,
        folder: mailboxToOpen,
        uidNext: newRange.uidNext,
        skip: newRange.skip,
        reason: newRange.reason,
        startUid: newRange.startUid,
        highestKnownUid: newRange.highestKnownUid,
        latestUid: newRange.latestUid,
        mailboxStateHighestUid: newRange.mailboxStateHighestUid,
        uidValidity
      });
      if (typeof newRange.uidNext === "number") {
        estimatedTotal = Math.max(0, newRange.uidNext - newRange.startUid);
      } else if (typeof mailboxExists === "number") {
        estimatedTotal = Math.max(0, mailboxExists - newRange.startUid + 1);
      }
      if (newRange.skip) {
        const finalBatch = flushBatch(true);
        if (finalBatch) yield finalBatch;
        return;
      }
    }
    const rangeLabel = describeNewModeFetchRange(newRange.startUid, newRange.uidNext);
    const fetchStrategy =
      explicitUids.length > 0
        ? "fetch-explicit-uids"
        : typeof newRange.uidNext === "number" && Number.isFinite(newRange.uidNext)
          ? "fetch-one"
          : "fetch-range";
    const start = Date.now();

    for await (const message of fetchNewModeMessages(
      client,
      newRange.startUid,
      newRange.uidNext,
      explicitUids
    )) {
      const attachmentsWithContent = await resolveAttachmentsForNewMode(
        client,
        message.uid,
        message.bodyStructure,
        account
      );
      const source = message.source;
      const nextMessage = source
        ? await parseImapMessage(
            account,
            mailboxToOpen,
            {
              uid: message.uid,
              source,
              flags: message.flags,
              envelope: message.envelope,
              internalDate: message.internalDate,
              bodyStructure: message.bodyStructure,
              headers: message.headers
            },
            client,
            linearModel,
            mailboxSpecialUse
          )
        : buildLightweightImapMessage({
            account,
            mailboxToOpen,
            folderSpecialUse: mailboxSpecialUse,
            uid: message.uid,
            flags: message.flags,
            envelope: message.envelope,
            internalDate: message.internalDate,
            attachments: attachmentsWithContent,
            headers: message.headers,
            linearModel
          });
      const nextMessageWithCalendarContent = source
        ? {
            ...nextMessage,
            attachments: mergeAttachmentContentForNewMode(
              nextMessage.attachments,
              attachmentsWithContent
            )
          }
        : nextMessage;
      currentBatch.push(nextMessageWithCalendarContent);
      totalProcessed += 1;

      if (currentBatch.length < batchSize && totalProcessed % progressEvery === 0) {
        yield progressBatch();
      }

      if (currentBatch.length >= batchSize) {
        const batch = flushBatch(false);
        if (batch) yield batch;
      }
    }

    const logger = getImapLogger();
    if (logger !== false) {
      logger.info?.({
        op: "fetch",
        mailbox: mailboxToOpen,
        range: explicitUids.length > 0 ? explicitUids.slice(0, 20).join(",") : rangeLabel,
        strategy: fetchStrategy,
        count: totalProcessed,
        ms: Date.now() - start
      });
    }

    const finalBatch = flushBatch(true);
    if (finalBatch) yield finalBatch;

    // A finished range is known up to its end, also where UIDs in it no longer
    // exist. Explicit UIDs say nothing about the UIDs between them, so there
    // only stored messages count.
    const fetchedRangeEnd =
      explicitUids.length === 0 && newRange.uidNext !== null ? newRange.uidNext - 1 : null;
    const highestUid =
      fetchedRangeEnd ??
      (totalProcessed > 0 ? await getLatestMessageUid(account.id, mailboxToOpen) : null);
    if (highestUid !== null) {
      await persistMailboxHighestUid({
        account,
        folderId: buildFolderId(account.id, mailboxToOpen),
        mailboxPath: mailboxToOpen,
        highestUid,
        uidValidity
      });
    }

    return;
  }

  if (typeof mailboxExists === "number" && mailboxExists <= 0) {
    const finalBatch = flushBatch(true);
    if (finalBatch) yield finalBatch;
    return;
  }

  const resumeFromUid = options?.resumeFromUid;
  const searchCriteria =
    mode === "full" && typeof resumeFromUid === "number" && resumeFromUid > 0
      ? { uid: `${resumeFromUid + 1}:*` }
      : mode === "full"
        ? { all: true }
        : { since: new Date(Date.now() - RECENT_SYNC_WINDOW_MS) };

  const start = Date.now();
  for await (const message of client.fetch(searchCriteria, fetchQuery)) {
    if (!message.source) continue;
    const parsedMessage = await parseImapMessage(
      account,
      mailboxToOpen,
      {
        uid: message.uid,
        source: message.source as Buffer,
        flags: message.flags,
        envelope: message.envelope as ImapEnvelope | undefined,
        internalDate: (message as any).internalDate,
        bodyStructure: (message as any).bodyStructure as ImapBodyStructure | undefined,
        headers: (message as any).headers as Buffer | undefined
      },
      client,
      linearModel,
      mailboxSpecialUse
    );
    currentBatch.push(parsedMessage);
    totalProcessed += 1;

    if (currentBatch.length < batchSize && totalProcessed % progressEvery === 0) {
      yield progressBatch();
    }

    if (currentBatch.length >= batchSize) {
      const batch = flushBatch(false);
      if (batch) yield batch;
    }
  }

  const logger = getImapLogger();
  if (logger !== false) {
    logger.info?.({
      op: "fetch",
      mailbox: mailboxToOpen,
      criteria: mode === "full" ? "all" : "since",
      count: totalProcessed,
      ms: Date.now() - start
    });
  }

  const finalBatch = flushBatch(true);
  if (finalBatch) yield finalBatch;

  } finally {
    releasePooledImapClient(account, client, logContext, { evict: true });
  }
}

export async function syncImapMessage(
  account: Account,
  mailboxPath: string,
  uid: number,
  clientId?: string
): Promise<Message | null> {
  const logContext = buildLogContext(account, clientId);
  const linearModel = await getCategoryLinearModel(account.id);
  return withPooledImapClient(account, logContext, async (client) => {
    await logImapOp("mailboxOpen", { mailbox: mailboxPath, ...logContext }, () =>
      client.mailboxOpen(mailboxPath)
    );
    const item = await logImapOp(
      "fetchOne",
      { mailbox: mailboxPath, uid, ...logContext },
      () =>
        client.fetchOne(
          String(uid),
          {
            source: true,
            flags: true,
            envelope: true,
            internalDate: true,
            bodyStructure: true,
            headers: true
          },
          { uid: true }
        )
    );
    if (item && (item as any).source) {
      return parseImapMessage(
        account,
        mailboxPath,
        {
          uid: item.uid,
          source: item.source as Buffer,
          flags: item.flags,
          envelope: item.envelope as ImapEnvelope | undefined,
          internalDate: (item as any).internalDate,
          bodyStructure: (item as any).bodyStructure as ImapBodyStructure | undefined,
          headers: (item as any).headers as Buffer | undefined
        },
        client,
        linearModel
      );
    }
    return null;
  });
}

export async function findMissingStoredMailboxCopies(
  account: Account,
  candidates: StoredMailboxCopyCandidate[],
  clientId?: string
) {
  const validCandidates = candidates.filter(
    (candidate) =>
      candidate.mailboxPath.trim().length > 0 &&
      typeof candidate.imapUid === "number" &&
      Number.isFinite(candidate.imapUid)
  );
  const missingIds = new Set<string>();
  if (validCandidates.length === 0) return missingIds;

  const logContext = buildLogContext(account, clientId);
  await withPooledImapClient(account, logContext, async (client) => {
    let currentMailbox = "";
    for (const candidate of validCandidates) {
      const mailboxPath = candidate.mailboxPath.trim();
      try {
        if (mailboxPath !== currentMailbox) {
          await logImapOp(
            "mailboxOpen",
            { mailbox: mailboxPath, readOnly: true, ...logContext },
            () => client.mailboxOpen(mailboxPath, { readOnly: true })
          );
          currentMailbox = mailboxPath;
        }
        const item = await logImapOp(
          "fetchOne",
          { mailbox: mailboxPath, uid: candidate.imapUid, ...logContext },
          () =>
            client.fetchOne(
              String(candidate.imapUid),
              { uid: true, envelope: true },
              { uid: true }
            )
        );
        if (!item) {
          missingIds.add(candidate.id);
          continue;
        }
        const storedMessageId = normalizeEnvelopeHeaderId(candidate.messageId);
        const fetchedMessageId = normalizeEnvelopeHeaderId(
          (item.envelope as ImapEnvelope | undefined)?.messageId
        );
        if (storedMessageId && fetchedMessageId && storedMessageId !== fetchedMessageId) {
          missingIds.add(candidate.id);
        }
      } catch {
        missingIds.add(candidate.id);
      }
    }
  });

  return missingIds;
}
