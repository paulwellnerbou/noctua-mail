"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const COPIED_INDICATOR_MS = 1200;

export function useCopyToClipboard() {
  const [copiedValue, setCopiedValue] = useState<string | null>(null);
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const copy = useCallback(async (value: string) => {
    const normalized = value.trim();
    if (!normalized) return;
    try {
      await navigator.clipboard.writeText(normalized);
      setCopiedValue(normalized);
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
      resetTimerRef.current = window.setTimeout(() => {
        setCopiedValue((current) => (current === normalized ? null : current));
        resetTimerRef.current = null;
      }, COPIED_INDICATOR_MS);
    } catch {
      // ignore
    }
  }, []);

  return { copiedValue, copy };
}
