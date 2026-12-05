import { invokeDesktopCommand, onDesktopEvent } from "@/lib/desktop";

/**
 * A download of this page that the desktop shell saw end. The shell keeps the
 * path to itself; `id` names the file to `revealDesktopDownload`.
 */
export type DesktopDownload = {
  id: number;
  fileName: string;
  success: boolean;
};

/** The shell raises this DOM event on the page that started a download. */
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
