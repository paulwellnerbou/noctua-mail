import { describe, expect, test } from "bun:test";
import { parseIcsEvents } from "@/lib/calendar";
import type { CalendarEvent } from "@/lib/data";
import { buildCalendarFeedIcs } from "./calendarFeed";

const HOUR_MS = 60 * 60 * 1000;

function buildEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  // 09:00 in Berlin on 10 July 2026.
  const start = Date.UTC(2026, 6, 10, 7, 0, 0);
  return {
    id: "evt-row-1",
    accountId: "acc-1",
    eventUid: "evt-1@example.test",
    summary: "Planning",
    startAtMs: start,
    endAtMs: start + HOUR_MS,
    allDay: false,
    sourceType: "local",
    createdAtMs: Date.UTC(2026, 5, 1, 12, 0, 0),
    updatedAtMs: Date.UTC(2026, 5, 2, 12, 0, 0),
    ...overrides
  };
}

function eventBlock(ics: string, uid: string) {
  const block = ics
    .split("BEGIN:VEVENT")
    .slice(1)
    .find((part) => part.includes(`UID:${uid}`));
  return (block ?? "").split("\r\n");
}

describe("buildCalendarFeedIcs", () => {
  test("wraps the events in a published calendar", () => {
    const ics = buildCalendarFeedIcs({ calendarName: "Work, private", events: [buildEvent()] });
    const lines = ics.split("\r\n");
    expect(lines[0]).toBe("BEGIN:VCALENDAR");
    expect(lines).toContain("VERSION:2.0");
    expect(lines).toContain("METHOD:PUBLISH");
    expect(lines).toContain("X-WR-CALNAME:Work\\, private");
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(1);
  });

  test("is an empty calendar without events", () => {
    const ics = buildCalendarFeedIcs({ calendarName: "Empty", events: [] });
    expect(ics).not.toContain("BEGIN:VEVENT");
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });

  test("stamps each event with its own change time, so the feed is stable between changes", () => {
    const events = [buildEvent()];
    const first = buildCalendarFeedIcs({ calendarName: "Cal", events });
    const block = eventBlock(first, "evt-1@example.test");
    expect(block).toContain("DTSTAMP:20260602T120000Z");
    expect(block).toContain("LAST-MODIFIED:20260602T120000Z");
    expect(buildCalendarFeedIcs({ calendarName: "Cal", events })).toBe(first);
  });

  test("writes a single zoned event in UTC and keeps the zone of a recurring one", () => {
    const ics = buildCalendarFeedIcs({
      calendarName: "Cal",
      events: [
        buildEvent({ startTimezone: "Europe/Berlin", endTimezone: "Europe/Berlin" }),
        buildEvent({
          id: "evt-row-2",
          eventUid: "evt-2@example.test",
          startTimezone: "Europe/Berlin",
          endTimezone: "Europe/Berlin",
          recurrenceRule: "FREQ=WEEKLY",
          excludedDates: [Date.UTC(2026, 6, 17, 7, 0, 0)]
        })
      ]
    });
    const single = eventBlock(ics, "evt-1@example.test");
    expect(single).toContain("DTSTART:20260710T070000Z");
    expect(single).toContain("DTEND:20260710T080000Z");

    const series = eventBlock(ics, "evt-2@example.test");
    expect(series).toContain("DTSTART;TZID=Europe/Berlin:20260710T090000");
    expect(series).toContain("DTEND;TZID=Europe/Berlin:20260710T100000");
    expect(series).toContain("RRULE:FREQ=WEEKLY");
    expect(series).toContain("EXDATE;TZID=Europe/Berlin:20260717T090000");
  });

  test("writes all-day events as dates", () => {
    const start = Date.UTC(2026, 11, 24);
    const ics = buildCalendarFeedIcs({
      calendarName: "Cal",
      events: [buildEvent({ allDay: true, startAtMs: start, endAtMs: start + 3 * 24 * HOUR_MS })]
    });
    const block = eventBlock(ics, "evt-1@example.test");
    expect(block).toContain("DTSTART;VALUE=DATE:20261224");
    expect(block).toContain("DTEND;VALUE=DATE:20261227");
  });

  test("writes no DTEND for an all-day event stored with its end on its start", () => {
    const start = Date.UTC(2026, 11, 24);
    const ics = buildCalendarFeedIcs({
      calendarName: "Cal",
      events: [buildEvent({ allDay: true, startAtMs: start, endAtMs: start })]
    });
    const block = eventBlock(ics, "evt-1@example.test");
    expect(block).toContain("DTSTART;VALUE=DATE:20261224");
    expect(block.some((line) => line.startsWith("DTEND"))).toBe(false);
  });

  test("writes a recurring event in UTC when its zone is UTC or unknown", () => {
    const ics = buildCalendarFeedIcs({
      calendarName: "Cal",
      events: [
        buildEvent({ startTimezone: "UTC", endTimezone: "UTC", recurrenceRule: "FREQ=WEEKLY" }),
        buildEvent({
          id: "evt-row-2",
          eventUid: "evt-2@example.test",
          startTimezone: "Customized Time Zone",
          endTimezone: "Customized Time Zone",
          recurrenceRule: "FREQ=WEEKLY"
        })
      ]
    });
    for (const uid of ["evt-1@example.test", "evt-2@example.test"]) {
      const block = eventBlock(ics, uid);
      expect(block).toContain("DTSTART:20260710T070000Z");
      expect(block).toContain("DTEND:20260710T080000Z");
    }
    expect(ics).not.toContain("TZID");
  });

  test("leaves out the organizer, who is stored as a display name and not as an address", () => {
    const ics = buildCalendarFeedIcs({
      calendarName: "Cal",
      events: [buildEvent({ organizer: "Ada Example" })]
    });
    expect(ics).not.toContain("ORGANIZER");
  });

  test("is read back by the ICS parser with the same instants and text", () => {
    const description = "Line one\nLine two; with, punctuation \\ and a long tail " + "x".repeat(120);
    const event = buildEvent({
      startTimezone: "Europe/Berlin",
      endTimezone: "Europe/Berlin",
      recurrenceRule: "FREQ=WEEKLY;BYDAY=FR",
      location: "Room 4, second floor",
      description
    });
    const [parsed] = parseIcsEvents(buildCalendarFeedIcs({ calendarName: "Cal", events: [event] }));
    expect(parsed.uid).toBe(event.eventUid);
    expect(parsed.summary).toBe("Planning");
    expect(parsed.location).toBe("Room 4, second floor");
    expect(parsed.description).toBe(description);
    expect(parsed.start?.getTime()).toBe(event.startAtMs);
    expect(parsed.end?.getTime()).toBe(event.endAtMs);
    expect(parsed.recurrenceRule).toBe("FREQ=WEEKLY;BYDAY=FR");
  });
});
