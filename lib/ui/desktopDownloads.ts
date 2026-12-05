import { invokeDesktopCommand, isDesktopShell, onDesktopEvent } from "@/lib/desktop";

/**
 * A download of this page that ended. The shell keeps the path of a saved
 * file to itself; `id` names the file to `revealDesktopDownload`.
 */
export type DesktopDownload =
  | { success: true; fileName: string; id: number }
  | { success: false; fileName: string };

/**
 * The shell raises this DOM event on the page that started a download. The
 * page raises it itself for a file the server did not send.
 */
const DOWNLOAD_FINISHED_EVENT = "noctua:download-finished";

/**
 * Calls `handler` for every download of this page that ends, saved or failed.
 * The desktop app's webview saves downloads without showing anything, so the
 * page has to. Returns the function that stops listening.
 */
export function onDesktopDownloadFinished(handler: (download: DesktopDownload) => void): () => void {
  return onDesktopEvent(DOWNLOAD_FINISHED_EVENT, handler);
}

/**
 * Shows a saved download in the file manager. Rejects when the shell no
 * longer knows the download or the file has been moved.
 */
export async function revealDesktopDownload(id: number): Promise<void> {
  await invokeDesktopCommand("reveal_download", { id });
}

/** What the action that shows a download is called on this computer. */
export function revealDownloadLabel(): string {
  return /\bMac/.test(navigator.userAgent) ? "Show in Finder" : "Show in folder";
}

/** The name the server gives the file it sends, as the attachment route writes it. */
function fileNameFrom(response: Response): string {
  const header = response.headers.get("Content-Disposition") ?? "";
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header)?.[1];
  if (encoded) return decodeURIComponent(encoded);
  return /filename="([^"]*)"/i.exec(header)?.[1] ?? "";
}

/** Has the webview save `file`, which the shell reports like any download. */
function saveFile(file: Blob, fileName: string): void {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(link.href);
}

async function fetchAndSave(url: string, givenName: string): Promise<void> {
  let fileName = givenName;
  try {
    const response = await fetch(url);
    fileName ||= fileNameFrom(response);
    if (!response.ok) throw new Error(`The server answered ${response.status}.`);
    saveFile(await response.blob(), fileName);
  } catch {
    const failed: DesktopDownload = { success: false, fileName };
    window.dispatchEvent(new CustomEvent(DOWNLOAD_FINISHED_EVENT, { detail: failed }));
  }
}

/**
 * In the desktop shell, fetches the file of a clicked download link of this
 * server and has the webview save what arrived. Left to itself, the webview
 * saves whatever the server answers under the file's name, an error message
 * included, and calls that a finished download. Does nothing in a browser,
 * which tells a failed download from a saved one itself. Returns the function
 * that stops it.
 */
export function fetchDownloadsForDesktopShell(): () => void {
  if (!isDesktopShell()) return () => {};
  const onClick = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || !(event.target instanceof Element)) return;
    const link = event.target.closest("a[download][href]");
    if (!(link instanceof HTMLAnchorElement)) return;
    // A link to a file the page made itself (`blob:`, `data:`) has no server to answer.
    if (!/^https?:$/.test(link.protocol) || link.host !== window.location.host) return;
    event.preventDefault();
    void fetchAndSave(link.href, link.download);
  };
  // Not capturing: a link whose own handler cancels the click starts no download.
  document.addEventListener("click", onClick);
  return () => document.removeEventListener("click", onClick);
}
