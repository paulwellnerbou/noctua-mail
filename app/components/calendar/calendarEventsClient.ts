"use client";

import type { CalendarEvent, CalendarReminder } from "@/lib/data";
import {
  buildAccountCalendarEventPath,
  buildAccountCalendarEventsPath,
  buildAccountRemindersPath
} from "@/lib/accountApiPaths";
import {
  expandCalendarEventForRange,
  filterCalendarReminderDuplicates,
  type CalendarEventOccurrence
} from "@/lib/calendarOccurrences";

export const CALENDAR_EVENTS_UPDATED_EVENT = "noctua:calendar-events-updated";

export type CalendarRangeEntries = {
  occurrences: CalendarEventOccurrence[];
  reminders: CalendarReminder[];
};

async function fetchItems<T>(path: string): Promise<T[]> {
  const res = await fetch(path);
  if (!res.ok) return [];
  return ((await res.json()) as { items?: T[] }).items ?? [];
}

async function fetchAccountRangeEntries(
  accountId: string,
  startMs: number,
  endMs: number
): Promise<CalendarRangeEntries> {
  const params = new URLSearchParams({ startMs: String(startMs), endMs: String(endMs) });
  const [events, reminders] = await Promise.all([
    fetchItems<CalendarEvent>(buildAccountCalendarEventsPath(accountId, params)),
    fetchItems<CalendarReminder>(buildAccountRemindersPath(accountId))
  ]);
  const occurrences = events.flatMap((event) => expandCalendarEventForRange(event, startMs, endMs));
  return { occurrences, reminders: filterCalendarReminderDuplicates(reminders, occurrences) };
}

/**
 * Everything the calendar shows in a time range for the given accounts. An
 * account that cannot be loaded is left out, so the others still show.
 */
export async function fetchCalendarRangeEntries(
  accountIds: string[],
  startMs: number,
  endMs: number
): Promise<CalendarRangeEntries> {
  const perAccount = await Promise.all(
    accountIds.map((accountId) =>
      fetchAccountRangeEntries(accountId, startMs, endMs).catch((error): CalendarRangeEntries => {
        console.error("[calendar] failed to load account", { accountId, error });
        return { occurrences: [], reminders: [] };
      })
    )
  );
  return {
    occurrences: perAccount.flatMap((entries) => entries.occurrences),
    reminders: perAccount.flatMap((entries) => entries.reminders)
  };
}

/**
 * Full row for one event. The range listing leaves out the raw ICS and the
 * source email snapshot; anything that shows those loads the event here.
 * Resolves to null when the event is gone or the request fails.
 */
export async function fetchCalendarEventById(
  accountId: string,
  eventId: string
): Promise<CalendarEvent | null> {
  try {
    const res = await fetch(buildAccountCalendarEventPath(accountId, eventId));
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; event?: CalendarEvent | null };
    return data.ok && data.event ? data.event : null;
  } catch {
    return null;
  }
}

export function dispatchCalendarEventsUpdatedEvent() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(CALENDAR_EVENTS_UPDATED_EVENT));
}

// Fired after a CalDAV sync round-trip settles. Distinct from the
// "events-updated" signal (which drives the sync) so listeners that react to
// *server* state — e.g. the write-back conflict banner — can refresh without
// re-triggering another sync and looping.
export const CALENDAR_SYNC_COMPLETED_EVENT = "noctua:calendar-sync-completed";

export function dispatchCalendarSyncCompletedEvent() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(CALENDAR_SYNC_COMPLETED_EVENT));
}
