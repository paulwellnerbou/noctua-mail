// Runs only under `bun run test:dom`, which preloads happy-dom.
import { afterEach, describe, expect, it } from "bun:test";
import { onDesktopMailLink, sendMailLinksToDesktopShell } from "./desktopMailLinks";

const page = window as unknown as Record<string, unknown>;
const originalOpen = window.open;
let stop = () => {};

/** Makes the page one inside the desktop shell and records what it asks to open. */
function enterShell(): string[] {
  page.__TAURI_INTERNALS__ = { invoke: async () => null };
  const opened: string[] = [];
  window.open = ((url?: string | URL) => {
    opened.push(String(url));
    return null;
  }) as typeof window.open;
  return opened;
}

/** Puts `html` into the page and clicks the element `selector` names. */
function click(html: string, selector: string): { prevented: boolean; reachedBody: boolean } {
  document.body.innerHTML = html;
  let reachedBody = false;
  // Where the shell plugin's own click handler listens.
  const onBodyClick = () => {
    reachedBody = true;
  };
  document.body.addEventListener("click", onBodyClick);
  // A click the page lets through ends here, before happy-dom follows the link.
  let leftAlone = false;
  const onUnhandledClick = (event: Event) => {
    leftAlone = !event.defaultPrevented;
    event.preventDefault();
  };
  window.addEventListener("click", onUnhandledClick);
  const target = document.querySelector(selector);
  if (!target) throw new Error(`nothing matches ${selector}`);
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  target.dispatchEvent(event);
  document.body.removeEventListener("click", onBodyClick);
  window.removeEventListener("click", onUnhandledClick);
  return { prevented: event.defaultPrevented && !leftAlone, reachedBody };
}

afterEach(() => {
  stop();
  stop = () => {};
  delete page.__TAURI_INTERNALS__;
  window.open = originalOpen;
  document.body.innerHTML = "";
});

describe("mail links in the desktop shell", () => {
  it("passes a clicked mail link to the shell instead of the system's mail program", () => {
    const opened = enterShell();
    stop = sendMailLinksToDesktopShell();

    const result = click(
      '<p><a href="mailto:list@example.com?subject=Hello" target="_blank"><span>Write to the list</span></a></p>',
      "span"
    );

    expect(opened).toEqual(["mailto:list@example.com?subject=Hello"]);
    expect(result).toEqual({ prevented: true, reachedBody: false });
  });

  it("leaves other links and clicks alone", () => {
    const opened = enterShell();
    stop = sendMailLinksToDesktopShell();

    const web = click('<a href="https://example.com/" target="_blank">A page</a>', "a");
    const text = click("<p>No link</p>", "p");

    expect(opened).toEqual([]);
    expect(web).toEqual({ prevented: false, reachedBody: true });
    expect(text).toEqual({ prevented: false, reachedBody: true });
  });

  it("leaves a mail link alone while its text is edited", () => {
    const opened = enterShell();
    stop = sendMailLinksToDesktopShell();

    const result = click(
      '<div contenteditable="true"><a href="mailto:someone@example.com">someone@example.com</a></div>',
      "a"
    );

    expect(opened).toEqual([]);
    expect(result.prevented).toBe(false);
  });

  it("does nothing in a browser", () => {
    const opened: string[] = [];
    window.open = ((url?: string | URL) => {
      opened.push(String(url));
      return null;
    }) as typeof window.open;
    stop = sendMailLinksToDesktopShell();

    const result = click('<a href="mailto:list@example.com" target="_blank">Write</a>', "a");

    expect(opened).toEqual([]);
    expect(result).toEqual({ prevented: false, reachedBody: true });
  });

  it("stops passing links on when asked to", () => {
    const opened = enterShell();
    sendMailLinksToDesktopShell()();

    click('<a href="mailto:list@example.com">Write</a>', "a");

    expect(opened).toEqual([]);
  });

  /** What the shell runs in the main window; true when the page took the link. */
  function offerMailLink(url: string): boolean {
    return !window.dispatchEvent(new CustomEvent("noctua:mail-link", { detail: { url }, cancelable: true }));
  }

  it("takes the mail links the shell offers until it stops listening", () => {
    const received: string[] = [];
    const stopListening = onDesktopMailLink((mailto) => received.push(mailto));

    expect(offerMailLink("mailto:list@example.com?subject=unsubscribe")).toBe(true);
    expect(received).toEqual(["mailto:list@example.com?subject=unsubscribe"]);

    stopListening();
    expect(offerMailLink("mailto:other@example.com")).toBe(false);
    expect(received).toHaveLength(1);
  });
});
