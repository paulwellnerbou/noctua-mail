import type { CalendarEvent } from "@/lib/data";
import { rescheduleCalendarRemindersByEventUid, upsertCalendarEvent } from "@/lib/serverDb";

// Reminders keep their own copy of the event's schedule, so it follows every edit.
export async function saveCalendarEventUpdate(accountId: string, updated: CalendarEvent) {
  await upsertCalendarEvent(accountId, updated);
  if (!updated.eventUid.trim()) return;
  await rescheduleCalendarRemindersByEventUid(accountId, updated.eventUid, {
    eventTitle: updated.summary,
    eventLocation: updated.location,
    eventDescription: updated.description,
    startTimezone: updated.startTimezone,
    recurrenceRule: updated.recurrenceRule,
    recurrenceDates: updated.recurrenceDates,
    excludedDates: updated.excludedDates,
    eventStartAtMs: updated.startAtMs,
    eventEndAtMs: updated.endAtMs,
    messageId: updated.messageId
  });
}
