import type { CalendarEvent } from "@/lib/data";
import {
  ICS_PRODID,
  buildVeventPropertyLines,
  escapeIcsText,
  foldLine,
  icsUtcStamp
} from "@/lib/caldav/icsSerializer";

function toFeedEvent(event: CalendarEvent): CalendarEvent {
  const feedEvent = { ...event };
  // A day clicked in the calendar is stored with its end on its start, which
  // iCalendar forbids; without a DTEND an all-day event lasts that one day.
  if (event.allDay && event.endAtMs != null && event.endAtMs <= event.startAtMs) {
    feedEvent.endAtMs = undefined;
  }
  // The feed ships no VTIMEZONE definitions, so a zone is kept only where the
  // event needs one: a recurring series has to follow its zone's daylight
  // saving. Everything else is exact in UTC and readable by any client.
  if (!event.recurrenceRule?.trim()) {
    feedEvent.startTimezone = undefined;
    feedEvent.endTimezone = undefined;
  }
  return feedEvent;
}

export function buildCalendarFeedIcs(params: {
  calendarName: string;
  events: CalendarEvent[];
}): string {
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    ICS_PRODID,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcsText(params.calendarName)}`
  ];

  for (const event of params.events) {
    // Stamping with the event's own change time keeps the feed byte-stable
    // between changes, which is what makes its ETag useful.
    const modified = new Date(event.updatedAtMs);
    lines.push(
      "BEGIN:VEVENT",
      ...buildVeventPropertyLines(toFeedEvent(event), modified),
      `LAST-MODIFIED:${icsUtcStamp(modified)}`,
      "END:VEVENT"
    );
  }

  lines.push("END:VCALENDAR");
  return `${lines.map(foldLine).join("\r\n")}\r\n`;
}
