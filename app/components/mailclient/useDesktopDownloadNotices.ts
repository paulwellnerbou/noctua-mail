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
      title: "Download failed",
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

/**
 * Shows a notice for every download of this window that ends in the desktop
 * app, whose webview saves files without showing anything itself. The shell
 * reports a download to the whole page, so only one user per window may be
 * `enabled`.
 */
export function useDesktopDownloadNotices(pushNotice: PushNotice, enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    return onDesktopDownloadFinished((download) =>
      pushNotice(buildDownloadNotice(download, pushNotice))
    );
  }, [enabled, pushNotice]);
}
