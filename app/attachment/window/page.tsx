"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { Button, Text } from "@radix-ui/themes";
import { Download, ExternalLink } from "lucide-react";
import { getAttachmentDownloadHref, getAttachmentFrameHref } from "@/app/components/AttachmentsList";
import InAppNoticeStack from "@/app/components/mailclient/InAppNoticeStack";
import { useDesktopDownloadNotices } from "@/app/components/mailclient/useDesktopDownloadNotices";
import { useInAppNotices } from "@/app/components/mailclient/useInAppNotices";
import { formatAttachmentPageTitle } from "@/lib/appBranding";
import { readAttachmentWindowTarget } from "@/lib/ui/attachmentWindow";
import { canOpenInDefaultApp, openInDefaultApp } from "@/lib/ui/desktopDownloads";
import { useWindowTitle } from "@/lib/ui/windowTitle";
import styles from "./page.module.css";

function subscribeToFragment(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

/** Null while the server renders: a fragment never reaches it. */
function useFragment(): string | null {
  return useSyncExternalStore(
    subscribeToFragment,
    () => window.location.hash,
    () => null
  );
}

/** Shows an attachment in the desktop app, whose webview cannot print it. */
export default function AttachmentWindowPage() {
  const fragment = useFragment();
  if (fragment === null) return <div className={styles.page} />;
  const target = readAttachmentWindowTarget(fragment);
  if (!target) {
    return (
      <div className={styles.page}>
        <div className={styles.state}>
          <Text size="2" color="red">This link leads to no attachment.</Text>
        </div>
      </div>
    );
  }
  return <AttachmentWindow key={fragment} url={target.url} fileName={target.fileName} />;
}

function AttachmentWindow({ url, fileName }: { url: string; fileName: string }) {
  const [canOpen, setCanOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const { inAppNotices, pushNotice, dismissNotice } = useInAppNotices();

  useWindowTitle(formatAttachmentPageTitle(fileName));
  useDesktopDownloadNotices(pushNotice);

  useEffect(() => {
    let active = true;
    void canOpenInDefaultApp(fileName).then((result) => {
      if (active) setCanOpen(result);
    });
    return () => {
      active = false;
    };
  }, [fileName]);

  const handleOpen = async () => {
    setOpening(true);
    await openInDefaultApp(url, fileName);
    setOpening(false);
  };

  return (
    <div className={styles.page}>
      <div className={styles.bar}>
        <Text size="2" truncate title={fileName} className={styles.fileName}>
          {fileName}
        </Text>
        <Button asChild size="1" variant="soft" color="gray">
          <a href={getAttachmentDownloadHref({ url }) ?? undefined} download={fileName || true}>
            <Download size={14} />
            Download
          </a>
        </Button>
        {canOpen && (
          <Button
            type="button"
            size="1"
            variant="soft"
            color="gray"
            title="Open in the default app, for example to print"
            loading={opening}
            onClick={() => void handleOpen()}
          >
            <ExternalLink size={14} />
            Open in default app
          </Button>
        )}
      </div>
      <iframe className={styles.frame} src={getAttachmentFrameHref(url)} title={fileName || "Attachment"} />
      <InAppNoticeStack
        className="inapp-notice-stack-pane"
        state={{ inAppNotices }}
        actions={{ onDismissNotice: dismissNotice }}
      />
    </div>
  );
}
