import { decodeHtmlEntities, escapeHtml } from "@/lib/html";
import { markdownToHtml } from "@/lib/markdownConvert";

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
const comparableLine = (line: string) => line.replace(/\s+/g, " ").trim();
const comparableLines = (text: string) => text.trim().split("\n").map(comparableLine);

const textOfHtml = (html: string) =>
  decodeHtmlEntities(html.replace(/<br\s*\/?>|<\/p>/gi, "\n").replace(/<[^>]+>/g, ""));

type LineMatch = (line: string, signatureLine: string) => boolean;

const sameLine: LineMatch = (line, signatureLine) => comparableLine(line) === signatureLine;

// Markdown made from the HTML writes links and escapes its own way, so the
// text a line renders to counts as well. A quoted line, a list item and a
// heading render to their text too, and are not a signature's line.
const sameMarkdownLine: LineMatch = (line, signatureLine) => {
  if (sameLine(line, signatureLine)) return true;
  const html = markdownToHtml(line).trim();
  return html.startsWith("<p>") && sameLine(textOfHtml(html), signatureLine);
};

const withSignature = (base: string, text: string) =>
  text ? `${base}${base ? "\n\n" : ""}${text}` : base;

/** `value` without the signature it ends with, or null when it ends otherwise. */
function withoutSignatureAtEnd(value: string, signatureText: string, matches: LineMatch) {
  const signature = comparableLines(signatureText);
  const lines = value.trimEnd().split("\n");
  const start = lines.length - signature.length;
  if (start < 0) return null;
  if (!signature.every((line, index) => matches(lines[start + index], line))) return null;
  return lines.slice(0, start).join("\n").trimEnd();
}

// Found from the end with plain searches: a pattern that walks the paragraphs
// gives up, or throws, on the data URL of a large inline image.
function lastParagraph(html: string) {
  if (html.slice(-4).toLowerCase() !== "</p>") return null;
  let from = html.length;
  let start: number;
  do {
    if (from <= 0) return null;
    start = Math.max(html.lastIndexOf("<p", from - 1), html.lastIndexOf("<P", from - 1));
    if (start < 0) return null;
    from = start;
  } while (!/[\s>]/.test(html.charAt(start + 2)));
  const inner = html.slice(html.indexOf(">", start) + 1, -4);
  return /<\/p>/i.test(inner) ? null : { start, inner };
}

function withoutHtmlSignature(html: string, signatureText: string) {
  let written = html.trimEnd();
  let last = lastParagraph(written);
  // Empty paragraphs after the signature count as little as empty lines do.
  while (last && /^(?:\s|<br\s*\/?>)*$/i.test(last.inner)) {
    written = written.slice(0, last.start).trimEnd();
    last = lastParagraph(written);
  }
  if (!last) return null;
  // A signature is text: a picture in its paragraph was put there by hand.
  if (/<img[\s>]/i.test(last.inner)) return null;
  // The paragraph is the signature when its text is nothing but that.
  if (withoutSignatureAtEnd(textOfHtml(last.inner), signatureText, sameLine) !== "") return null;
  return written.slice(0, last.start);
}

function replaceSignatureInText(
  value: string,
  previousText: string | null,
  nextText: string,
  quotedText: string,
  matches: LineMatch
) {
  const quoted = quotedText.trim();
  const body = value.trimEnd();
  if (quoted && body.endsWith(quoted)) {
    const own = previousText
      ? withoutSignatureAtEnd(body.slice(0, -quoted.length), previousText, matches)
      : null;
    // The last lines are the original's: a signature found there is not ours.
    if (own === null) return withSignature(value, nextText);
    return [withSignature(own, nextText), quoted].filter(Boolean).join("\n\n");
  }
  const base = previousText ? withoutSignatureAtEnd(value, previousText, matches) : null;
  return withSignature(base ?? value, nextText);
}

/**
 * Puts `nextText` in place of the signature of a text, and at its end when it
 * has none. A text made from the HTML ends with `quotedText`, the quoted
 * original, and has the signature above it.
 */
export function replaceTextSignature(
  value: string,
  previousText: string | null,
  nextText: string,
  quotedText = ""
) {
  return replaceSignatureInText(value, previousText, nextText, quotedText, sameLine);
}

/** As `replaceTextSignature`, for a Markdown text. */
export function replaceMarkdownSignature(
  value: string,
  previousText: string | null,
  nextText: string,
  quotedText = ""
) {
  return replaceSignatureInText(value, previousText, nextText, quotedText, sameMarkdownLine);
}

/** Puts `nextHtml` at the end of an HTML body, in place of the signature that ends it. */
export function replaceHtmlSignature(value: string, previousText: string | null, nextHtml: string) {
  const base = previousText ? withoutHtmlSignature(value, previousText) : null;
  return `${base ?? value}${nextHtml}`;
}
