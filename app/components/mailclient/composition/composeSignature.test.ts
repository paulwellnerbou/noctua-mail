import { describe, expect, it } from "bun:test";
import {
  getSignatureBlocks,
  replaceHtmlSignature,
  replaceTextSignature
} from "./composeSignature";

const first = getSignatureBlocks("-- \nJane Doe\nTel:  +00 123 & more");
const second = getSignatureBlocks("Cheers\nJane");

describe("getSignatureBlocks", () => {
  it("makes one paragraph with a line break for every line", () => {
    expect(getSignatureBlocks("  Kind regards\n<Jane>  ")).toEqual({
      text: "Kind regards\n<Jane>",
      html: "<p>Kind regards<br>&lt;Jane&gt;</p>"
    });
  });

  it("makes nothing from a signature without text", () => {
    expect(getSignatureBlocks(" \n ")).toEqual({ text: "", html: "" });
  });
});

describe("replaceTextSignature", () => {
  it("adds the signature below the text", () => {
    expect(replaceTextSignature("Hello", null, second.text)).toBe("Hello\n\nCheers\nJane");
    expect(replaceTextSignature("", null, second.text)).toBe("Cheers\nJane");
  });

  it("puts another signature in the place of the one at the end", () => {
    const written = replaceTextSignature("Hello", null, first.text);
    expect(replaceTextSignature(written, first.text, second.text)).toBe("Hello\n\nCheers\nJane");
    expect(replaceTextSignature(written, first.text, "")).toBe("Hello");
  });

  it("finds a signature whose spaces a tab switch has rewritten", () => {
    // The spaces at the end of a line and between words are gone, a markdown
    // line break has added two.
    const fromHtml = "Hello\n\n--\nJane Doe\nTel: +00 123 & more\n";
    const fromMarkdown = "Hello\n\n--  \nJane Doe  \nTel: +00 123 & more";
    expect(replaceTextSignature(fromHtml, first.text, second.text)).toBe("Hello\n\nCheers\nJane");
    expect(replaceTextSignature(fromMarkdown, first.text, "")).toBe("Hello");
  });

  it("leaves a signature that is not at the end, or only part of a line", () => {
    const moved = "Cheers\nJane\n\nHello";
    expect(replaceTextSignature(moved, second.text, "")).toBe(moved);
    expect(replaceTextSignature("Hello\n\nMany Cheers\nJane", second.text, "")).toBe(
      "Hello\n\nMany Cheers\nJane"
    );
    expect(replaceTextSignature("Jane", second.text, "")).toBe("Jane");
  });
});

describe("replaceHtmlSignature", () => {
  it("adds the signature after the body", () => {
    expect(replaceHtmlSignature("<p>Hello</p>", null, second.html)).toBe(
      "<p>Hello</p><p>Cheers<br>Jane</p>"
    );
  });

  it("puts another signature in the place of the one that was inserted", () => {
    const written = replaceHtmlSignature("<p>Hello</p>", null, first.html);
    expect(replaceHtmlSignature(written, first.text, second.html)).toBe(
      "<p>Hello</p><p>Cheers<br>Jane</p>"
    );
    expect(replaceHtmlSignature(written, first.text, "")).toBe("<p>Hello</p>");
  });

  it("finds the signature in the markup the editor made of it", () => {
    const span = (text: string) => `<span style="white-space: pre-wrap;">${text}</span>`;
    const exported =
      `<p class="paragraph" dir="ltr">${span("Hello")}</p>` +
      `<p class="paragraph" dir="ltr">${span("--")}<br>${span("Jane Doe")}<br>` +
      `${span("Tel: +00 123 &amp; more")}</p>`;
    const body = `<p class="paragraph" dir="ltr">${span("Hello")}</p>`;
    expect(replaceHtmlSignature(exported, first.text, second.html)).toBe(`${body}${second.html}`);
    expect(replaceHtmlSignature(exported, first.text, "")).toBe(body);
  });

  it("finds the signature before empty paragraphs at the end", () => {
    const html = '<p>Hello</p><p>Cheers<br>Jane</p><p class="paragraph"><br></p>\n<p></p>';
    expect(replaceHtmlSignature(html, second.text, "")).toBe("<p>Hello</p>");
  });

  it("leaves the body when its last paragraph is not the signature", () => {
    const edited = "<p>Hello</p><p>Cheers<br>Jane and John</p>";
    const moved = "<p>Cheers<br>Jane</p><p>Hello</p>";
    const preformatted = "<p>Hello</p><pre>Cheers\nJane</pre>";
    expect(replaceHtmlSignature(edited, second.text, "")).toBe(edited);
    expect(replaceHtmlSignature(moved, second.text, "")).toBe(moved);
    expect(replaceHtmlSignature(preformatted, second.text, "")).toBe(preformatted);
    expect(replaceHtmlSignature("", second.text, second.html)).toBe(second.html);
  });
});
