// Runs only under `bun run test:dom`, which preloads lib/testSetupDom.ts to
// register happy-dom before any component module loads.
import { afterEach, describe, expect, it } from "bun:test";
import { keyIsForMailList } from "./listShortcuts";

const composerAside = { composerCoversMails: false, composerHandingOver: false };

function focusedIn(html: string) {
  document.body.innerHTML = html;
  return document.body.querySelector<HTMLElement>("[data-focused]");
}

const takesKeyFrom = (html: string) =>
  keyIsForMailList({ target: focusedIn(html), ...composerAside });

describe("keyIsForMailList", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("takes a key pressed on the page, a mail row or a button", () => {
    expect(keyIsForMailList({ target: document.body, ...composerAside })).toBe(true);
    expect(keyIsForMailList({ target: null, ...composerAside })).toBe(true);
    expect(takesKeyFrom('<div data-message-list-row="true" tabindex="0" data-focused></div>')).toBe(true);
    expect(takesKeyFrom("<header><button data-focused>Refresh</button></header>")).toBe(true);
  });

  it("leaves a key that is typed into a field", () => {
    expect(takesKeyFrom("<input data-focused />")).toBe(false);
    expect(takesKeyFrom("<textarea data-focused></textarea>")).toBe(false);
    expect(takesKeyFrom("<select data-focused><option>All</option></select>")).toBe(false);
    expect(takesKeyFrom('<div contenteditable="true"><p data-focused>Hello</p></div>')).toBe(false);
  });

  it("leaves a key pressed in a dialog or a menu", () => {
    expect(takesKeyFrom('<div role="dialog"><button data-focused>Cancel</button></div>')).toBe(false);
    expect(takesKeyFrom('<div role="alertdialog"><button data-focused>Delete</button></div>')).toBe(false);
    expect(takesKeyFrom('<div role="menu"><div role="menuitem" tabindex="-1" data-focused>Forward</div></div>')).toBe(false);
    expect(takesKeyFrom('<div role="menu" tabindex="-1" data-focused></div>')).toBe(false);
    expect(takesKeyFrom('<div role="listbox"><div role="option" tabindex="-1" data-focused>09:00</div></div>')).toBe(false);
  });

  it("leaves every key while the composer covers the mails or is handed over", () => {
    const row = focusedIn('<div data-message-list-row="true" tabindex="0" data-focused></div>');
    expect(
      keyIsForMailList({ target: row, composerCoversMails: true, composerHandingOver: false })
    ).toBe(false);
    expect(
      keyIsForMailList({ target: document.body, composerCoversMails: false, composerHandingOver: true })
    ).toBe(false);
  });
});
