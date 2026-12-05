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
