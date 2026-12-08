// Runs only under `bun run test:dom`, which preloads happy-dom before this
// client component (and Lexical) are imported.
import { afterEach, describe, expect, it } from "bun:test";
import React from "react";
import { cleanup, render, waitFor } from "@testing-library/react";
import ComposeEditor from "./ComposeEditor";

afterEach(() => cleanup());

describe("ComposeEditor links", () => {
  it("drops the new-window target from the links of loaded HTML", async () => {
    let latestHtml = "";
    const { container } = render(
      <ComposeEditor
        initialHtml={'<p>See <a href="https://example.com/offer" target="_blank" rel="noopener">the offer</a>.</p>'}
        resetKey={1}
        onChange={(html) => {
          latestHtml = html;
        }}
      />
    );

    const link = await waitFor(() => {
      const anchor = container.querySelector<HTMLAnchorElement>("[contenteditable='true'] a");
      expect(anchor?.textContent).toBe("the offer");
      expect(anchor?.hasAttribute("target")).toBe(false);
      return anchor!;
    });
    expect(link.getAttribute("href")).toBe("https://example.com/offer");
    expect(link.getAttribute("rel")).toBe("noopener");

    await waitFor(() => {
      expect(latestHtml).toContain('href="https://example.com/offer"');
    });
    expect(latestHtml).not.toContain("target=");
  });
});

describe("ComposeEditor changes", () => {
  it("reports the content it is loaded with as not written by the user", async () => {
    const changes: Array<{ text: string; byUser: boolean }> = [];
    const editor = (html: string, resetKey: number) => (
      <ComposeEditor
        initialHtml={html}
        resetKey={resetKey}
        onChange={(_html, text, byUser) => changes.push({ text, byUser })}
      />
    );
    const { rerender } = render(editor("<p>First mail</p>", 1));
    await waitFor(() => expect(changes.map((change) => change.text)).toContain("First mail"));

    // The next mail is loaded into the editor that is already there.
    rerender(editor("<p>Second mail</p>", 2));
    await waitFor(() => expect(changes.map((change) => change.text)).toContain("Second mail"));

    expect(changes.filter((change) => change.byUser)).toEqual([]);
  });

  it("does not take a cursor that moves right after a load for an edit", async () => {
    const changes: Array<{ text: string; byUser: boolean }> = [];
    const editor = (html: string, resetKey: number) => (
      <ComposeEditor
        initialHtml={html}
        resetKey={resetKey}
        onChange={(_html, text, byUser) => changes.push({ text, byUser })}
      />
    );
    const { rerender, container } = render(editor("<p>First mail</p>", 1));
    await waitFor(() => expect(changes.map((change) => change.text)).toContain("First mail"));

    rerender(editor("<p>Second mail</p>", 2));
    // The load is in the editor after a microtask, its report waits for the
    // next frame.
    await Promise.resolve();
    const root = container.querySelector("[contenteditable]")!;
    const text = document.createTreeWalker(root, NodeFilter.SHOW_TEXT).nextNode()!;
    window.getSelection()!.setBaseAndExtent(text, 2, text, 2);
    document.dispatchEvent(new Event("selectionchange"));
    await waitFor(() => expect(changes.map((change) => change.text)).toContain("Second mail"));

    expect(changes.filter((change) => change.byUser)).toEqual([]);
  });
});
