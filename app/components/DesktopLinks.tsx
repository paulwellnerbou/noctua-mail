"use client";

import { useEffect } from "react";
import { fetchDownloadsForDesktopShell } from "@/lib/ui/desktopDownloads";
import { sendMailLinksToDesktopShell } from "@/lib/ui/desktopMailLinks";

/** Part of every page, so that mail and download links act alike in all windows of the desktop app. */
export default function DesktopLinks() {
  useEffect(() => sendMailLinksToDesktopShell(), []);
  useEffect(() => fetchDownloadsForDesktopShell(), []);
  return null;
}
