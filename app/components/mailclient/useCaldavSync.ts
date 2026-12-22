"use client";

import { useEffect } from "react";
import type { Account } from "@/lib/data";
import { buildAccountCalendarSyncPath } from "@/lib/accountApiPaths";
import { useStableByKey } from "@/lib/ui/stableByKey";
import {
  CALENDAR_EVENTS_UPDATED_EVENT,
  dispatchCalendarSyncCompletedEvent
} from "@/app/components/calendar/calendarEventsClient";

const DEFAULT_SYNC_INTERVAL_MS = 15 * 60 * 1000;
const LOCAL_CHANGE_DEBOUNCE_MS = 1500;

export type UseCaldavSyncParams = {
  accounts: Account[];
  enabled: boolean;
  apiFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
};

/**
 * Keeps the CalDAV calendars of all accounts in sync, not only the active
 * one's: the calendar can show and edit the events of every account.
 */
export function useCaldavSync({ accounts, enabled, apiFetch }: UseCaldavSyncParams) {
  const caldavAccounts = accounts.flatMap(({ id, caldav }) =>
    caldav?.url
      ? [{ accountId: id, url: caldav.url, intervalMs: caldav.syncIntervalMs ?? DEFAULT_SYNC_INTERVAL_MS }]
      : []
  );
  // Reloading the account list must not restart the sync unless the CalDAV
  // settings differ.
  const targets = useStableByKey(caldavAccounts, JSON.stringify(caldavAccounts));

  useEffect(() => {
    if (!enabled || targets.length === 0) return;

    const syncAccount = async (accountId: string) => {
      try {
        await apiFetch(buildAccountCalendarSyncPath(accountId), { method: "POST" });
      } catch (error) {
        console.warn("[caldav-sync] sync request failed", { accountId, error });
      } finally {
        // Signal listeners (e.g. the write-back conflict banner) that server
        // state may have changed — without re-dispatching the events-updated
        // signal that drives this sync, which would loop.
        dispatchCalendarSyncCompletedEvent();
      }
    };
    const syncAll = () => targets.forEach(({ accountId }) => void syncAccount(accountId));

    syncAll();
    const timers = targets.map(({ accountId, intervalMs }) =>
      window.setInterval(() => void syncAccount(accountId), intervalMs)
    );
    // Local edits dispatch CALENDAR_EVENTS_UPDATED_EVENT; sync shortly after so
    // the change reaches the server without waiting for the periodic tick.
    // Debounced to coalesce bursts (e.g. multi-step edits).
    let debounceTimer: number | undefined;
    const onLocalChange = () => {
      window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(syncAll, LOCAL_CHANGE_DEBOUNCE_MS);
    };
    window.addEventListener(CALENDAR_EVENTS_UPDATED_EVENT, onLocalChange);
    return () => {
      timers.forEach((timer) => window.clearInterval(timer));
      window.clearTimeout(debounceTimer);
      window.removeEventListener(CALENDAR_EVENTS_UPDATED_EVENT, onLocalChange);
    };
  }, [targets, enabled, apiFetch]);
}
