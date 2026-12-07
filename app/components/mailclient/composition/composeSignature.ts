import { decodeHtmlEntities, escapeHtml } from "@/lib/html";

export function getSignatureBlocks(body: string) {
  const text = body.trim();
  if (!text) return { text: "", html: "" };
  return {
    text,
    html: `<p>${escapeHtml(text).replace(/\n/g, "<br>")}</p>`
  };
}

// The editor and the tab switches rewrite a signature they are given: the
// markup around its lines, and the spaces at their ends and between words.
// So it is found again by its lines, not by the string that was inserted.
const comparableLine = (line: string) => line.replace(/[\s ]+/g, " ").trim();
const comparableLines = (text: string) => text.trim().split("\n").map(comparableLine);

const EMPTY_PARAGRAPHS_AT_END = /(?:\s*<p(?:\s[^>]*)?>(?:\s|<br\s*\/?>)*<\/p>)*\s*$/i;
const PARAGRAPH_AT_END = /<p(?:\s[^>]*)?>((?:(?!<\/?p[\s>])[\s\S])*)<\/p>$/i;

function withoutTextSignature(value: string, signatureText: string) {
  const signature = comparableLines(signatureText);
  const lines = value.trimEnd().split("\n");
  const start = lines.length - signature.length;
  if (start < 0) return value;
  if (!signature.every((line, index) => comparableLine(lines[start + index]) === line)) return value;
  return lines.slice(0, start).join("\n").trimEnd();
}

function withoutHtmlSignature(html: string, signatureText: string) {
  const written = html.replace(EMPTY_PARAGRAPHS_AT_END, "");
  const last = PARAGRAPH_AT_END.exec(written);
  if (!last) return html;
  const text = decodeHtmlEntities(last[1].replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, ""));
  if (comparableLines(text).join("\n") !== comparableLines(signatureText).join("\n")) return html;
  return written.slice(0, last.index);
}

/** Puts `nextText` at the end of a text, in place of the signature that ends it. */
export function replaceTextSignature(value: string, previousText: string | null, nextText: string) {
  const base = previousText ? withoutTextSignature(value, previousText) : value;
  if (!nextText) return base;
  return `${base}${base ? "\n\n" : ""}${nextText}`;
}

/** Puts `nextHtml` at the end of an HTML body, in place of the signature that ends it. */
export function replaceHtmlSignature(value: string, previousText: string | null, nextHtml: string) {
  const base = previousText ? withoutHtmlSignature(value, previousText) : value;
  return `${base}${nextHtml}`;
}
