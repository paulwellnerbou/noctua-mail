import { describe, expect, it } from "bun:test";
import { htmlToMarkdown } from "@/lib/markdownConvert";
import {
  getSignatureBlocks,
  replaceHtmlSignature,
  replaceMarkdownSignature,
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

  describe("in a text that ends with the quoted original", () => {
    const quoted = "On Monday, Alex wrote:\n> Hi\n> Cheers\n> Jane";

    it("puts another signature in the place of the one above the original", () => {
      const fromHtml = `Hello\n\n--\nJane Doe\nTel: +00 123 & more\n\n${quoted}`;
      expect(replaceTextSignature(fromHtml, first.text, second.text, quoted)).toBe(
        `Hello\n\nCheers\nJane\n\n${quoted}`
      );
      expect(replaceTextSignature(fromHtml, first.text, "", quoted)).toBe(`Hello\n\n${quoted}`);
      expect(replaceTextSignature(`${first.text}\n\n${quoted}`, first.text, "", quoted)).toBe(quoted);
    });

    it("finds a signature that was added below the original", () => {
      const written = replaceTextSignature(`Hello\n\n${quoted}`, null, first.text, quoted);
      expect(written).toBe(`Hello\n\n${quoted}\n\n${first.text}`);
      expect(replaceTextSignature(written, first.text, second.text, quoted)).toBe(
        `Hello\n\n${quoted}\n\nCheers\nJane`
      );
    });

    it("leaves the original's last lines when they are the signature's", () => {
      const forwarded = "Alex wrote:\n\nHi\n\nCheers\nJane";
      const body = `Hello\n\n${forwarded}`;
      expect(replaceTextSignature(body, second.text, "", forwarded)).toBe(body);
      expect(replaceTextSignature(body, second.text, first.text, forwarded)).toBe(
        `${body}\n\n${first.text}`
      );
    });
  });
});

describe("replaceMarkdownSignature", () => {
  const contact = getSignatureBlocks(
    "-- \nJane Doe <jane_doe@example.com>\nhttps://example.com/a_b\n\n*Example* [Ltd.]"
  );
  const span = (text: string) => `<span style="white-space: pre-wrap;">${text}</span>`;
  // The editor links addresses, and the conversion escapes what Markdown reads.
  const fromHtml = htmlToMarkdown(
    `<p dir="auto">${span("Hello")}</p><p dir="auto">${span("--")}<br>${span("Jane Doe &lt;")}` +
      `<a href="mailto:jane_doe@example.com">${span("jane_doe@example.com")}</a>${span("&gt;")}<br>` +
      `<a href="https://example.com/a_b">${span("https://example.com/a_b")}</a><br><br>` +
      `${span("*Example* [Ltd.]")}</p>`
  );

  it("finds a signature in the Markdown that was made from the HTML", () => {
    expect(fromHtml).toContain("[jane\\_doe@example.com](mailto:jane_doe@example.com)");
    expect(replaceMarkdownSignature(fromHtml, contact.text, second.text)).toBe(
      "Hello\n\nCheers\nJane"
    );
    expect(replaceMarkdownSignature(fromHtml, contact.text, "")).toBe("Hello");
  });

  it("puts another signature in the place of the one it added", () => {
    const written = replaceMarkdownSignature("Hello", null, contact.text);
    expect(written).toBe(`Hello\n\n${contact.text}`);
    expect(replaceMarkdownSignature(written, contact.text, second.text)).toBe(
      "Hello\n\nCheers\nJane"
    );
  });

  it("finds a signature above the quoted original", () => {
    const quoted = "On Monday, Alex wrote:\n> Hi";
    expect(
      replaceMarkdownSignature(`${fromHtml}\n\n${quoted}`, contact.text, second.text, quoted)
    ).toBe(`Hello\n\nCheers\nJane\n\n${quoted}`);
  });

  it("leaves lines that only render to the signature's text", () => {
    const quotedLines = "Hello\n\n> Cheers\n> Jane";
    const list = "Hello\n\n- Cheers\n- Jane";
    const heading = "Hello\n\n# Cheers\nJane";
    expect(replaceMarkdownSignature(quotedLines, second.text, "")).toBe(quotedLines);
    expect(replaceMarkdownSignature(list, second.text, "")).toBe(list);
    expect(replaceMarkdownSignature(heading, second.text, "")).toBe(heading);
    expect(replaceMarkdownSignature("Hello\n\nCheers\nJohn", second.text, "")).toBe(
      "Hello\n\nCheers\nJohn"
    );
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

  it("finds the signature in a mail with a large inline image", () => {
    // 6 MB: a pattern that walks the paragraphs fails on it in Safari's
    // engine and throws in Chrome's.
    const image = `<p><img src="data:image/png;base64,${"A".repeat(6_000_000)}"></p>`;
    const html = `<p>Hello</p>${image}${first.html}`;
    expect(replaceHtmlSignature(html, first.text, second.html)).toBe(
      `<p>Hello</p>${image}${second.html}`
    );
    expect(replaceHtmlSignature(`${html}<p><br></p>`, first.text, "")).toBe(`<p>Hello</p>${image}`);
    const imageLast = `<p>Hello</p>${first.html}${image}`;
    expect(replaceHtmlSignature(imageLast, first.text, "")).toBe(imageLast);
  });

  it("leaves a signature whose paragraph got a picture", () => {
    const html = '<p>Hello</p><p>Cheers<br>Jane<img src="data:image/png;base64,AAAA"></p>';
    expect(replaceHtmlSignature(html, second.text, "")).toBe(html);
  });

  it("is not misled by tags that only start like a paragraph", () => {
    expect(replaceHtmlSignature("<pre>Cheers\nJane</p>", second.text, "")).toBe(
      "<pre>Cheers\nJane</p>"
    );
    expect(replaceHtmlSignature("<P CLASS=\"a\">Cheers<BR/>Jane</P>", second.text, "")).toBe("");
    const nested = "<p>Hello</p><p>Cheers<br>Jane<picture></picture></p>";
    expect(replaceHtmlSignature(nested, second.text, "")).toBe("<p>Hello</p>");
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
