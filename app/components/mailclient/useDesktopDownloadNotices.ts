"use client";

import { useEffect } from "react";
import {
  type DesktopDownload,
  onDesktopDownloadFinished,
  revealDesktopDownload,
  revealDownloadLabel
} from "@/lib/ui/desktopDownloads";
import { NOTICE_TIMEOUTS } from "./constants";
import type { NoticeInput } from "./types";

type PushNotice = (notice: NoticeInput) => void;

/**
 * The notice for a download that ended. A saved one offers to show the file;
 * `pushNotice` reports it when that fails.
 */
export function buildDownloadNotice(download: DesktopDownload, pushNotice: PushNotice): NoticeInput {
  if (!download.success) {
    return {
      type: "error",
      title: download.toOpen ? "Could not open the file" : "Download failed",
      description: download.fileName || undefined
    };
  }
  return {
    type: "success",
    title: "Download finished",
    description: download.fileName,
    // Said outright: the compose window keeps a notice without a duration
    // until it is dismissed.
    durationMs: NOTICE_TIMEOUTS.success,
    actionLabel: revealDownloadLabel(),
    onAction: async () => {
      try {
        await revealDesktopDownload(download.id);
      } catch (error) {
        pushNotice({
          type: "error",
          title: "Could not show the download",
          description: error instanceof Error ? error.message : String(error)
        });
      }
    }
  };
}

type DownloadNoticeOptions = {
  /** The shell reports a download to the whole page, so one user per window may be enabled. */
  enabled?: boolean;
  /**
   * Given by a window that keeps a list of its errors. Its error notices lead
   * to that list, so what went wrong with a download has to be on it.
   */
  reportError?: (message: string) => void;
};

/**
 * Shows a notice for every download of this window that ends in the desktop
 * app, whose webview saves files without showing anything itself.
 */
export function useDesktopDownloadNotices(
  pushNotice: PushNotice,
  { enabled = true, reportError }: DownloadNoticeOptions = {}
): void {
  useEffect(() => {
    if (!enabled) return;
    const show: PushNotice = (notice) => {
      if (notice.type === "error" && reportError) {
        reportError([notice.title, notice.description].filter(Boolean).join(": "));
      } else {
        pushNotice(notice);
      }
    };
    return onDesktopDownloadFinished((download) => show(buildDownloadNotice(download, show)));
  }, [enabled, pushNotice, reportError]);
}
