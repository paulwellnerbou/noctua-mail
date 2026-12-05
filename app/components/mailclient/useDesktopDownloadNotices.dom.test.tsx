// Runs only under `bun run test:dom`, which preloads happy-dom.
import { afterEach, describe, expect, it } from "bun:test";
import { cleanup, renderHook } from "@testing-library/react";
import type { DesktopDownload } from "@/lib/ui/desktopDownloads";
import type { NoticeInput } from "./types";
import { useDesktopDownloadNotices } from "./useDesktopDownloadNotices";

afterEach(() => cleanup());

/** What the shell does in the page when a download has ended. */
function endDownload(download: DesktopDownload) {
  window.dispatchEvent(new CustomEvent("noctua:download-finished", { detail: download }));
}

describe("useDesktopDownloadNotices", () => {
  it("shows one notice per download in a window that also embeds a silent user", () => {
    const pushed: NoticeInput[] = [];
    const pushNotice = (notice: NoticeInput) => pushed.push(notice);
    const mailClient = renderHook(() => useDesktopDownloadNotices(pushNotice));
    renderHook(() => useDesktopDownloadNotices(pushNotice, { enabled: false }));

    endDownload({ id: 1, fileName: "report.pdf", success: true });
    endDownload({ fileName: "broken.bin", success: false });

    expect(pushed.map((notice) => [notice.title, notice.description])).toEqual([
      ["Download finished", "report.pdf"],
      ["Download failed", "broken.bin"]
    ]);

    mailClient.unmount();
    endDownload({ id: 3, fileName: "late.pdf", success: true });
    expect(pushed).toHaveLength(2);
  });

  it("starts and stops showing notices with its switch", () => {
    const pushed: NoticeInput[] = [];
    const pushNotice = (notice: NoticeInput) => pushed.push(notice);
    const { rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useDesktopDownloadNotices(pushNotice, { enabled }),
      { initialProps: { enabled: false } }
    );

    endDownload({ id: 1, fileName: "unseen.pdf", success: true });
    expect(pushed).toHaveLength(0);

    rerender({ enabled: true });
    endDownload({ id: 2, fileName: "seen.pdf", success: true });
    expect(pushed.map((notice) => notice.description)).toEqual(["seen.pdf"]);
  });

  it("puts what went wrong on the error list of a window that keeps one", () => {
    const pushed: NoticeInput[] = [];
    const reported: string[] = [];
    renderHook(() =>
      useDesktopDownloadNotices((notice) => pushed.push(notice), {
        reportError: (message) => reported.push(message)
      })
    );

    endDownload({ fileName: "broken.bin", success: false });
    endDownload({ id: 2, fileName: "report.pdf", success: true });

    expect(reported).toEqual(["Download failed: broken.bin"]);
    expect(pushed.map((notice) => notice.title)).toEqual(["Download finished"]);
  });
});
