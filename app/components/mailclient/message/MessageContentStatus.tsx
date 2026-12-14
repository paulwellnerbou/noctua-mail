import { useEffect, useState } from "react";
import type React from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@radix-ui/themes";
import { MESSAGE_CONTENT_SLOW_MS } from "../constants";
import styles from "./MessageContentStatus.module.css";

export function ContentLoadingPanel({
  label,
  action
}: {
  label: string;
  action?: React.ReactNode;
}) {
  return (
    <div className={styles.loading}>
      <div className={styles.row}>
        <span className={styles.label} role="status" aria-live="polite">
          {label}
        </span>
        {action}
      </div>
      <div className={styles.skeleton} aria-hidden="true">
        <span className={styles.line} />
        <span className={styles.line} />
        <span className={`${styles.line} ${styles.lineShort}`} />
      </div>
    </div>
  );
}

function LoadingWithReload({ onReload }: { onReload: () => void }) {
  const [attempt, setAttempt] = useState(0);
  const [slowAttempt, setSlowAttempt] = useState<number | null>(null);
  const isSlow = slowAttempt === attempt;

  useEffect(() => {
    const timer = window.setTimeout(() => setSlowAttempt(attempt), MESSAGE_CONTENT_SLOW_MS);
    return () => window.clearTimeout(timer);
  }, [attempt]);

  return (
    <ContentLoadingPanel
      label={
        isSlow
          ? "Still loading… This is taking longer than usual."
          : "Loading message content…"
      }
      action={
        isSlow ? (
          <Button
            size="1"
            variant="soft"
            color="gray"
            onClick={() => {
              setAttempt((current) => current + 1);
              onReload();
            }}
          >
            <RefreshCw size={12} />
            Reload
          </Button>
        ) : null
      }
    />
  );
}

type MessageContentStatusProps = {
  loading: boolean;
  error?: string | null;
  onReload: () => void;
};

/** Stands in for the body of a mail whose content is not there yet. */
export default function MessageContentStatus({
  loading,
  error,
  onReload
}: MessageContentStatusProps) {
  if (loading) return <LoadingWithReload onReload={onReload} />;
  if (error) {
    return (
      <div className={`${styles.error} ${styles.row}`} role="alert">
        <span className={styles.label}>{error}</span>
        <Button size="1" variant="soft" color="red" onClick={onReload}>
          <RefreshCw size={12} />
          Retry
        </Button>
      </div>
    );
  }
  return (
    <div className={`${styles.idle} ${styles.row}`}>
      <span className={styles.label}>The message content is not loaded.</span>
      <Button size="1" variant="soft" color="gray" onClick={onReload}>
        <RefreshCw size={12} />
        Load
      </Button>
    </div>
  );
}
