import { isDesktopShell } from "@/lib/desktop";

/**
 * The shell raises this DOM event in the main window for a `mailto:` link
 * that was followed in any of its windows.
 */
const MAIL_LINK_EVENT = "noctua:mail-link";

/**
 * Calls `handler` with every `mailto:` link the desktop shell offers. In the
 * desktop app the mail app is the mail program, so it writes those mails
 * itself. Returns the function that stops listening.
 */
export function onDesktopMailLink(handler: (mailto: string) => void): () => void {
  const listener = (event: Event) => {
    // Takes the link. Left alone, the shell gives it to the system's mail program.
    event.preventDefault();
    handler((event as CustomEvent<{ url: string }>).detail.url);
  };
  window.addEventListener(MAIL_LINK_EVENT, listener);
  return () => window.removeEventListener(MAIL_LINK_EVENT, listener);
}

/**
 * In the desktop shell, passes the clicks on the page's `mailto:` links to
 * the shell, which hands them to the main window. Does nothing in a browser,
 * where the browser decides which mail program a link opens. Returns the
 * function that stops it.
 */
export function sendMailLinksToDesktopShell(): () => void {
  if (!isDesktopShell()) return () => {};
  const onClick = (event: MouseEvent) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    const link = event.target.closest("a[href]");
    if (!(link instanceof HTMLAnchorElement) || link.protocol !== "mailto:") return;
    // A click into a link of a text being edited places the cursor.
    if (link.isContentEditable) return;
    event.preventDefault();
    // Kept from the shell plugin's own click handler, which gives links meant
    // for a new window to the system's mail program.
    event.stopPropagation();
    window.open(link.href);
  };
  // Capturing, to come before that handler, which listens on the body.
  document.addEventListener("click", onClick, true);
  return () => document.removeEventListener("click", onClick, true);
}
