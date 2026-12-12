import { useEffect, useRef } from "react";
import {
  DETACHED_COMPOSE_EVENT_STORAGE_KEY,
  parseDetachedComposeEvent,
  type DetachedComposeEvent
} from "@/lib/ui/detachedComposeHandoff";
import { useSyncedRef } from "@/lib/ui/latestRef";
import type { NoticeInput } from "./types";

type DetachedComposeEventsParams = {
  activeAccountId: string;
  pushNotice: (notice: NoticeInput) => void;
  /** Brings the view up to date with what the composer window did. */
  reconcile: (event: DetachedComposeEvent) => void;
  waitForSyncJob: (accountId: string, jobId: string) => Promise<unknown>;
};

/** Takes over in the main window what a composer window leaves when it closes. */
export function useDetachedComposeEvents(params: DetachedComposeEventsParams) {
  const paramsRef = useRef(params);
  useSyncedRef(paramsRef, params);

  useEffect(() => {
    const reconcileIfActive = (payload: DetachedComposeEvent) => {
      const { activeAccountId, reconcile } = paramsRef.current;
      if (payload.accountId === activeAccountId) reconcile(payload);
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== DETACHED_COMPOSE_EVENT_STORAGE_KEY) return;
      const payload = parseDetachedComposeEvent(event.newValue);
      if (!payload) return;
      const { activeAccountId, pushNotice, waitForSyncJob } = paramsRef.current;
      payload.notices?.forEach((notice) => pushNotice(notice));
      reconcileIfActive(payload);
      if (!payload.syncJobId || payload.accountId !== activeAccountId) return;
      // Only then is the sent mail in the Sent folder and in its thread.
      void waitForSyncJob(payload.accountId, payload.syncJobId)
        .catch((error) => {
          console.warn("[noctua] Sent sync of a composer window failed", error);
        })
        .then(() => reconcileIfActive(payload));
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);
}
