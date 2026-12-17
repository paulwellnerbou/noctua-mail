import { afterEach, describe, expect, it } from "bun:test";
import { revealDownloadLabel } from "@/lib/ui/desktopDownloads";
import { closeShellPage, openShellPage } from "@/lib/ui/testDesktopShellPage";
import { NOTICE_TIMEOUTS } from "./constants";
import type { NoticeInput } from "./types";
import { buildDownloadNotice } from "./useDesktopDownloadNotices";

afterEach(closeShellPage);

describe("buildDownloadNotice", () => {
  it("offers to show a saved download", async () => {
    const calls: unknown[][] = [];
    openShellPage(async (...call) => {
      calls.push(call);
      return null;
    });
    const pushed: NoticeInput[] = [];

    const notice = buildDownloadNotice(
      { id: 3, fileName: "report.pdf", success: true },
      (next) => pushed.push(next)
    );

    expect(notice).toMatchObject({
      type: "success",
      title: "Download finished",
      description: "report.pdf",
      durationMs: NOTICE_TIMEOUTS.success,
      actionLabel: revealDownloadLabel()
    });
    await notice.onAction?.();
    expect(calls).toEqual([["reveal_download", { id: 3 }]]);
    expect(pushed).toEqual([]);
  });

  it("says why a saved download could not be shown", async () => {
    // A shell command that fails rejects with its message, not with an Error.
    openShellPage(() => Promise.reject("The file is no longer where it was saved."));
    const pushed: NoticeInput[] = [];

    const notice = buildDownloadNotice(
      { id: 3, fileName: "report.pdf", success: true },
      (next) => pushed.push(next)
    );
    await notice.onAction?.();

    expect(pushed).toEqual([
      {
        type: "error",
        title: "Could not show the download",
        description: "The file is no longer where it was saved."
      }
    ]);
  });

  it("says that a file could not be opened when it was not to be kept", () => {
    const notice = buildDownloadNotice({ fileName: "report.pdf", success: false, toOpen: true }, () => {});

    expect(notice).toMatchObject({ type: "error", title: "Could not open the file", description: "report.pdf" });
  });

  it("reports a failed download without an action", () => {
    const notice = buildDownloadNotice(
      { fileName: "report.pdf", success: false },
      () => {}
    );

    expect(notice).toEqual({
      type: "error",
      title: "Download failed",
      description: "report.pdf"
    });
  });
});
