import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { type AccountRouteParams, getAccountIdFromParams } from "@/app/api/_helpers/accountContext";
import { getAttachmentMeta } from "@/lib/db";
import { requireSessionAccountOr403, requireSessionOr401 } from "@/lib/auth";
import { loadAttachmentData } from "@/lib/mail/attachmentData";
import { normalizeContentType } from "@/lib/mail/attachmentMatch";
import { ensureHtmlDocumentTitle, escapeHtml } from "@/lib/html";
import { formatAttachmentPageTitle } from "@/lib/appBranding";
import { removeMessageAttachmentEverywhere } from "@/lib/mail/removeMessageAttachment";
import { requireAccountAndMessageContext } from "@/app/api/_helpers/message/routeHelpers";
import { appendMessageIdToError } from "@/app/api/_helpers/message/errorFormatting";

type Params = AccountRouteParams & {
  params: Promise<{
    id?: string;
    accountId?: string;
    messageId?: string;
    attachmentId?: string;
  }>;
};

// Browsers shrink an image to the window and zoom it on click only when it is
// the top-level document; framed, it stays at full size. The preview shell
// therefore draws images itself. `margin:auto` rather than centring alignment
// keeps an overflowing zoomed image scrollable to its top-left corner.
const IMAGE_PREVIEW_STYLE = [
  "body{display:flex}",
  "img{position:absolute;inset:0;margin:auto;max-width:100%;max-height:100%}",
  "img.zoomable{cursor:zoom-in}",
  "img.full{position:static;flex:none;max-width:none;max-height:none;cursor:zoom-out}"
].join("");

const IMAGE_PREVIEW_SCRIPT = `(() => {
const img = document.querySelector("img");
const fits = () => img.naturalWidth <= innerWidth && img.naturalHeight <= innerHeight;
const sync = () => img.classList.toggle("zoomable", !fits());
img.addEventListener("load", sync);
addEventListener("resize", sync);
img.addEventListener("click", (event) => {
  if (img.classList.contains("full")) {
    img.classList.remove("full");
  } else if (!fits()) {
    const x = event.offsetX / img.clientWidth;
    const y = event.offsetY / img.clientHeight;
    img.classList.add("full");
    // Keep the clicked spot under the pointer.
    scrollTo(x * img.naturalWidth - event.clientX, y * img.naturalHeight - event.clientY);
  }
});
// Which formats decode depends on the browser. One it cannot draw goes into
// a frame instead, where the browser offers it as a download.
img.addEventListener("error", () => {
  const frame = document.createElement("iframe");
  frame.src = img.src;
  img.replaceWith(frame);
});
// Assigned last: a cached or instantly failing image must not fire before
// its listeners exist.
img.src = img.dataset.src;
})();`;

/** CSP source expression that allows exactly this inline style or script text. */
function cspHashSource(text: string) {
  return `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
}

export async function GET(request: Request, { params }: Params) {
  const session = requireSessionOr401(request);
  if (session instanceof NextResponse) return session;
  const accountId = await getAccountIdFromParams(params);
  const { messageId: messageIdParam, attachmentId: attachmentIdParam } = await params;
  const { searchParams } = new URL(request.url);
  const messageId = messageIdParam ?? "";
  const attachmentId = attachmentIdParam ?? "";

  if (!accountId || !messageId || !attachmentId) {
    return NextResponse.json({ ok: false, message: "Missing parameters" }, { status: 400 });
  }
  const access = requireSessionAccountOr403(session, accountId);
  if (access instanceof NextResponse) return access;

  const attachment = await getAttachmentMeta(accountId, messageId, attachmentId);
  if (!attachment) {
    return NextResponse.json({ ok: false, message: "Attachment not found" }, { status: 404 });
  }

  // A directly served attachment is titled by the browser from the URL's last
  // segment — the opaque attachment id — so a preview window asks for a
  // titled shell around it instead. The data is not touched here; the frame
  // fetches it from this same route without the flag.
  if (searchParams.get("preview") === "1") {
    const frameUrl = new URL(request.url);
    frameUrl.searchParams.delete("preview");
    const src = escapeHtml(frameUrl.pathname + frameUrl.search);
    const contentType = normalizeContentType(attachment.contentType);
    // The browser's built-in text viewer draws default black text on a
    // transparent canvas, so a text attachment needs a light backdrop behind
    // the frame; images and PDFs sit on the dark one.
    const backdrop = contentType.startsWith("text/") ? "#fff" : "#1f1d1a";
    const isImage = contentType.startsWith("image/");
    const style = [
      `html,body{margin:0;height:100%;background:${backdrop}}`,
      "iframe{border:0;display:block;width:100%;height:100%}",
      isImage ? IMAGE_PREVIEW_STYLE : ""
    ].join("");
    const shell = [
      '<!doctype html><html lang="en"><head>',
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width,initial-scale=1">',
      `<style>${style}</style></head><body>`,
      isImage
        ? `<img data-src="${src}" alt="${escapeHtml(attachment.filename ?? "")}">` +
          `<script>${IMAGE_PREVIEW_SCRIPT}</script>`
        : `<iframe src="${src}"></iframe>`,
      "</body></html>"
    ].join("");
    // The shell needs only its own inline style and script and the attachment
    // from this origin, so nothing else may load or run in it.
    const contentSecurityPolicy = [
      "default-src 'none'",
      "img-src 'self'",
      "frame-src 'self'",
      `style-src ${cspHashSource(style)}`,
      ...(isImage ? [`script-src ${cspHashSource(IMAGE_PREVIEW_SCRIPT)}`] : [])
    ].join("; ");
    return new NextResponse(
      ensureHtmlDocumentTitle(shell, formatAttachmentPageTitle(attachment.filename)),
      {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy": contentSecurityPolicy
        }
      }
    );
  }

  const data = await loadAttachmentData(accountId, messageId, {
    id: attachmentId,
    filename: attachment.filename ?? undefined,
    contentType: attachment.contentType ?? undefined,
    cid: attachment.cid ?? undefined
  });
  if (!data) {
    return NextResponse.json({ ok: false, message: "Attachment data not found" }, { status: 404 });
  }

  const rawName = attachment.filename ?? "attachment";
  const asciiName = rawName.replace(/[^\x20-\x7E]+/g, "_");
  const encodedName = encodeURIComponent(rawName);
  const shouldDownload = searchParams.get("download") === "1";
  const disposition = shouldDownload ? "attachment" : "inline";

  return new NextResponse(data, {
    headers: {
      "Content-Type": attachment.contentType ?? "application/octet-stream",
      "Content-Disposition": `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodedName}`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'"
    }
  });
}

// Maps orchestrator failures to HTTP status codes: validation problems the
// client can't retry away (400/404/422) vs. an IMAP round-trip that failed
// mid-rewrite (502).
function statusForRemovalError(message: string) {
  if (message === "Attachment not found") return 404;
  if (message === "Message is missing IMAP metadata") return 400;
  if (
    message === "Message source is unavailable" ||
    message === "Could not locate the attachment in the message source"
  ) {
    return 422;
  }
  return 502;
}

export async function DELETE(request: Request, { params }: Params) {
  const accountId = await getAccountIdFromParams(params);
  const { messageId: messageIdParam, attachmentId: attachmentIdParam } = await params;
  const messageId = (messageIdParam ?? "").trim();
  const attachmentId = (attachmentIdParam ?? "").trim();

  const context = await requireAccountAndMessageContext(
    request,
    { accountId, messageId },
    {
      missingFieldsMessage: "Missing accountId/messageId",
      missingMessageMessage: "Message not found in local cache.",
      requireImapMetadata: true,
      missingImapMetadataMessage: "Message is missing IMAP metadata to rewrite."
    }
  );
  if (context instanceof NextResponse) return context;

  if (!attachmentId) {
    return NextResponse.json({ ok: false, message: "Missing attachmentId" }, { status: 400 });
  }

  const { account, clientId, message } = context;
  try {
    const result = await removeMessageAttachmentEverywhere(account, message, attachmentId, clientId);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Failed to remove attachment";
    return NextResponse.json(
      { ok: false, message: appendMessageIdToError(detail, messageId) },
      { status: statusForRemovalError(detail) }
    );
  }
}
