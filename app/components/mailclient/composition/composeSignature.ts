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
// markup around its lines, the spaces at their ends and between words, and
// where a paragraph ends. So it is found again by its lines, not by the
// string that was inserted.
const comparableLine = (line: string) => line.replace(/\s+/g, " ").trim();
const comparableLines = (text: string) => text.trim().split("\n").map(comparableLine);

const textOfHtml = (html: string) =>
  decodeHtmlEntities(html.replace(/<br\s*\/?>|<\/p>/gi, "\n").replace(/<[^>]+>/g, ""));

/**
 * The text a line of Markdown renders to. Null for a quoted line, a list item
 * and a heading: they render to their text too, and are not a signature's line.
 */
function renderedText(line: string) {
  const html = markdownToHtml(line).trim();
  return html.startsWith("<p>") ? comparableLine(textOfHtml(html)) : null;
}

// A text can be Markdown, or made from it, and Markdown writes links and
// escapes its own way. HTML and its text can be made from Markdown, which
// renders the signature: an address in angle brackets becomes a link. So a
// line is the signature's too when one is what the other renders to.
function isSignatureLine(line: string, signatureLine: string) {
  const text = comparableLine(line);
  return (
    text === signatureLine ||
    renderedText(line) === signatureLine ||
    text === renderedText(signatureLine)
  );
}

const withSignature = (base: string, text: string) =>
  text ? `${base}${base ? "\n\n" : ""}${text}` : base;

/** `value` without the signature it ends with, or null when it ends otherwise. */
function withoutSignatureAtEnd(value: string, signatureText: string) {
  const signature = comparableLines(signatureText);
  const lines = value.trimEnd().split("\n");
  const start = lines.length - signature.length;
  if (start < 0) return null;
  if (!signature.every((line, index) => isSignatureLine(lines[start + index], line))) return null;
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
  const innerStart = html.indexOf(">", start) + 1;
  const inner = html.slice(innerStart, -4);
  return /<\/p>/i.test(inner) ? null : { start, innerStart, inner };
}

/** The lines of a paragraph, a line break apart. */
function paragraphLines(inner: string) {
  const lines: Array<{ end: number; html: string }> = [];
  let start = 0;
  for (const lineBreak of inner.matchAll(/<br\s*\/?>/gi)) {
    lines.push({ end: lineBreak.index, html: inner.slice(start, lineBreak.index) });
    start = lineBreak.index + lineBreak[0].length;
  }
  lines.push({ end: inner.length, html: inner.slice(start) });
  return lines;
}

const hasPicture = (html: string) => /<img[\s>]/i.test(html);
const isEmptyLine = (html: string) => !hasPicture(html) && !textOfHtml(html).trim();

function closesWhatItOpens(html: string) {
  let open = 0;
  for (const [tag] of html.matchAll(/<\/?[a-z][^>]*>/gi)) {
    if (/^<(?:br|img|hr|wbr)[\s/>]/i.test(tag)) continue;
    open += tag.startsWith("</") ? -1 : 1;
    if (open < 0) return false;
  }
  return open === 0;
}

/**
 * `html` without the signature it ends with, or null when it ends otherwise.
 * HTML made from a text is one paragraph for the whole mail, and HTML made
 * from Markdown starts a paragraph at every empty line: the signature's
 * lines are looked for across both.
 */
function withoutHtmlSignature(html: string, signatureText: string) {
  const signature = comparableLines(signatureText).filter(Boolean);
  let rest = html.trimEnd();
  let missing = signature.length;
  for (;;) {
    const paragraph = lastParagraph(rest);
    if (!paragraph) return null;
    const lines = paragraphLines(paragraph.inner);
    let first = lines.length;
    while (first > 0 && missing > 0) {
      const line = lines[first - 1].html;
      // A signature is text: a picture in one of its lines was put there by hand.
      if (hasPicture(line)) return null;
      const text = textOfHtml(line);
      // Empty lines and paragraphs come and go with the conversions.
      if (text.trim()) {
        if (!isSignatureLine(text, signature[missing - 1])) return null;
        missing -= 1;
      }
      first -= 1;
    }
    let kept = first;
    while (kept > 0 && isEmptyLine(lines[kept - 1].html)) kept -= 1;
    if (kept === 0) {
      rest = rest.slice(0, paragraph.start);
      if (missing === 0) return rest;
      rest = rest.trimEnd();
      continue;
    }
    const cut = lines[kept - 1].end;
    // An element that stays open across the cut would lose its end.
    if (!closesWhatItOpens(paragraph.inner.slice(cut))) return null;
    return `${rest.slice(0, paragraph.innerStart + cut).trimEnd()}</p>`;
  }
}

/**
 * Puts `nextText` in place of the signature of a text or a Markdown source,
 * and at its end when it has none. A text made from the HTML ends with
 * `quotedText`, the quoted original, and has the signature above it.
 */
export function replaceTextSignature(
  value: string,
  previousText: string | null,
  nextText: string,
  quotedText = ""
) {
  const quoted = quotedText.trim();
  const body = value.trimEnd();
  if (quoted && body.endsWith(quoted)) {
    const own = previousText
      ? withoutSignatureAtEnd(body.slice(0, -quoted.length), previousText)
      : null;
    // The last lines are the original's: a signature found there is not ours.
    if (own === null) return withSignature(value, nextText);
    return [withSignature(own, nextText), quoted].filter(Boolean).join("\n\n");
  }
  const base = previousText ? withoutSignatureAtEnd(value, previousText) : null;
  return withSignature(base ?? value, nextText);
}

/** Puts `nextHtml` at the end of an HTML body, in place of the signature that ends it. */
export function replaceHtmlSignature(value: string, previousText: string | null, nextHtml: string) {
  const base = previousText ? withoutHtmlSignature(value, previousText) : null;
  return `${base ?? value}${nextHtml}`;
}
