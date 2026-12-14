import { describe, expect, it } from "bun:test";
import {
  hasHtmlContent,
  hasMeaningfulHtmlText,
  hasTextContent,
  isMessageContentMissing,
  needsMessageContentHydration
} from "./messageView";

describe("hasMeaningfulHtmlText", () => {
  it("returns true for regular html content", () => {
    expect(hasMeaningfulHtmlText("<p>Hello Simon</p>")).toBe(true);
  });

  it("returns false for apple mail style empty html fragments", () => {
    const html = [
      '<html><body><div><blockquote type="cite"><div><div>',
      '<meta http-equiv="content-type" content="text/html; charset=us-ascii">',
      '<p class="MsoNormal" style="margin:0"></p>',
      "<div><br></div>",
      "</div></div></blockquote></div></body></html>"
    ].join("");

    expect(hasMeaningfulHtmlText(html)).toBe(false);
  });

  it("returns false for image-only html", () => {
    const html = '<div><img src="https://example.com/test.png" alt=""></div>';

    expect(hasHtmlContent(html)).toBe(true);
    expect(hasMeaningfulHtmlText(html)).toBe(false);
  });
});

describe("message content hydration state", () => {
  it("treats empty attachment-only messages with source as loaded", () => {
    expect(
      needsMessageContentHydration({
        body: "",
        htmlBody: undefined,
        hasSource: true,
        mailboxPath: "INBOX",
        imapUid: 42
      })
    ).toBe(false);
  });

  it("treats metadata-only IMAP messages without source as hydratable", () => {
    expect(
      needsMessageContentHydration({
        body: "",
        htmlBody: undefined,
        hasSource: false,
        mailboxPath: "INBOX",
        imapUid: 42
      })
    ).toBe(true);
  });

  it("treats empty local messages without IMAP metadata as settled", () => {
    expect(
      needsMessageContentHydration({
        body: "",
        htmlBody: undefined,
        hasSource: false,
        mailboxPath: undefined,
        imapUid: undefined
      })
    ).toBe(false);
  });

  it("detects non-empty text bodies", () => {
    expect(hasTextContent("Hello")).toBe(true);
    expect(hasTextContent("")).toBe(false);
  });
});

describe("isMessageContentMissing", () => {
  const listRow = {
    body: "",
    htmlBody: undefined,
    bodyOmitted: true,
    hasSource: true,
    mailboxPath: "INBOX",
    imapUid: 42
  };

  it("treats a list row of a synced mail as not loaded", () => {
    expect(isMessageContentMissing(listRow)).toBe(true);
  });

  it("treats a synced mail that is really empty as loaded", () => {
    expect(isMessageContentMissing({ ...listRow, bodyOmitted: undefined })).toBe(false);
  });

  it("treats a mail whose source was never downloaded as not loaded", () => {
    expect(
      isMessageContentMissing({ ...listRow, bodyOmitted: undefined, hasSource: false })
    ).toBe(true);
  });

  it("treats a list row that got its content as loaded", () => {
    expect(isMessageContentMissing({ ...listRow, body: "Hello" })).toBe(false);
    expect(isMessageContentMissing({ ...listRow, htmlBody: "<p>Hello</p>" })).toBe(false);
  });
});
