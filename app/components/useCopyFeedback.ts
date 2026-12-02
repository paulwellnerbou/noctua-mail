"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const DEFAULT_RESET_MS = 1200;

/**
 * Copies text to the clipboard and reports which key was copied until `resetMs` passes.
 * One timer covers every key, so a new copy moves the confirmation rather than adding one.
 */
export function useCopyFeedback(resetMs = DEFAULT_RESET_MS) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const copy = useCallback(
    async (text: string, key: string = text) => {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        // Denied clipboard access just leaves the button unconfirmed.
        return;
      }
      setCopiedKey(key);
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
      resetTimerRef.current = window.setTimeout(() => {
        setCopiedKey(null);
        resetTimerRef.current = null;
      }, resetMs);
    },
    [resetMs]
  );

  return { copiedKey, copy };
}
