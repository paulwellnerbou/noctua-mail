import { describe, expect, test } from "bun:test";
import { parseIcsEvents } from "@/lib/calendar";
import type { CalendarEvent } from "@/lib/data";
import {
  calendarEventToIcs,
  calendarPreviewToDbEvent,
  escapeIcsText,
  foldLine,
  patchIcsForEvent,
  parseIcsLastModified,
  toIcsParamText
} from "./icsSerializer";

const BASE_ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Test//EN",
  "BEGIN:VEVENT",
  "UID:evt-1@example.test",
  "DTSTAMP:20260101T090000Z",
  "LAST-MODIFIED:20260105T120000Z",
  "DTSTART:20260110T090000Z",
  "DTEND:20260110T093000Z",
  "SUMMARY:Weekly sync",
  "RRULE:FREQ=WEEKLY;BYDAY=MO",
  "ORGANIZER:mailto:boss@example.test",
  "ATTENDEE;CN=Me;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:me@example.test",
  "ATTENDEE;CN=Other;PARTSTAT=DECLINED:mailto:other@example.test",
  "SEQUENCE:3",
  "X-CUSTOM-PROP:keepme",
  "BEGIN:VALARM",
  "ACTION:DISPLAY",
  "TRIGGER:-PT15M",
  "END:VALARM",
  "END:VEVENT",
  "END:VCALENDAR"
].join("\r\n");

function buildEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  const start = Date.UTC(2026, 0, 10, 9, 0, 0);
  return {
    id: "evt-row-1",
    accountId: "acc-1",
    eventUid: "evt-1@example.test",
    summary: "Weekly sync",
    startAtMs: start,
    endAtMs: start + 30 * 60 * 1000,
    allDay: false,
    recurrenceRule: "FREQ=WEEKLY;BYDAY=MO",
    sourceType: "caldav",
    createdAtMs: start,
    updatedAtMs: start,
    ...overrides
  };
}

function lineFor(ics: string, needle: string): string | undefined {
  return ics.split(/\r\n|\n/).find((l) => l.includes(needle));
}

describe("patchIcsForEvent", () => {
  test("adds EXDATE while preserving VALARM and X-props", () => {
    const event = buildEvent({ excludedDates: [Date.UTC(2026, 0, 17, 9, 0, 0)] });
    const out = patchIcsForEvent(BASE_ICS, event);
    expect(out).toContain("EXDATE:");
    expect(out).toContain("BEGIN:VALARM");
    expect(out).toContain("TRIGGER:-PT15M");
    expect(out).toContain("X-CUSTOM-PROP:keepme");
  });

  test("emits EXDATE with VALUE=DATE for all-day events", () => {
    const event = buildEvent({ allDay: true, excludedDates: [Date.UTC(2026, 0, 17, 0, 0, 0)] });
    const out = patchIcsForEvent(BASE_ICS, event);
    expect(out).toContain("EXDATE;VALUE=DATE:20260117");
  });

  test("emits EXDATE/RDATE with TZID as wall time in that zone", () => {
    // 09:00 in Berlin is 08:00 UTC in January.
    const event = buildEvent({
      startTimezone: "Europe/Berlin",
      excludedDates: [Date.UTC(2026, 0, 17, 8, 0, 0)],
      recurrenceDates: [Date.UTC(2026, 0, 24, 8, 0, 0)]
    });
    const out = patchIcsForEvent(BASE_ICS, event);
    expect(out).toContain("EXDATE;TZID=Europe/Berlin:20260117T090000");
    expect(out).toContain("RDATE;TZID=Europe/Berlin:20260124T090000");
  });

  test("writes a zoned DTSTART/DTEND as wall time in that zone", () => {
    // 09:00 in Berlin is 07:00 UTC in July.
    const start = Date.UTC(2026, 6, 10, 7, 0, 0);
    const event = buildEvent({
      startAtMs: start,
      endAtMs: start + 60 * 60 * 1000,
      startTimezone: "Europe/Berlin",
      endTimezone: "Europe/Berlin"
    });
    const out = patchIcsForEvent(BASE_ICS, event);
    expect(lineFor(out, "DTSTART")).toBe("DTSTART;TZID=Europe/Berlin:20260710T090000");
    expect(lineFor(out, "DTEND")).toBe("DTEND;TZID=Europe/Berlin:20260710T100000");
  });

  test("keeps the zone and wall time of a zone it cannot resolve", () => {
    const rawIcs = BASE_ICS.replace(
      "DTSTART:20260110T090000Z",
      "DTSTART;TZID=Customized Time Zone:20260110T090000"
    )
      .replace("DTEND:20260110T093000Z", "DTEND;TZID=Customized Time Zone:20260110T093000")
      .replace(
        "RRULE:FREQ=WEEKLY;BYDAY=MO",
        "RRULE:FREQ=WEEKLY;BYDAY=MO\r\nEXDATE;TZID=Customized Time Zone:20260117T090000"
      );
    const [preview] = parseIcsEvents(rawIcs);
    const event = { ...calendarPreviewToDbEvent(preview, "acc-1", "caldav"), summary: "Renamed" };
    expect(event.startTimezone).toBe("Customized Time Zone");

    const out = patchIcsForEvent(rawIcs, event);
    expect(lineFor(out, "SUMMARY")).toBe("SUMMARY:Renamed");
    expect(lineFor(out, "DTSTART")).toBe("DTSTART;TZID=Customized Time Zone:20260110T090000");
    expect(lineFor(out, "DTEND")).toBe("DTEND;TZID=Customized Time Zone:20260110T093000");
    expect(lineFor(out, "EXDATE")).toBe("EXDATE;TZID=Customized Time Zone:20260117T090000");
  });

  test("keeps an unresolvable zone name that needs quoting or holds a backslash", () => {
    for (const tzid of ['"Custom, Zone"', '"(UTC+01:00) Custom; Zone"', "Custom\\Zone"]) {
      const rawIcs = BASE_ICS.replace(
        "DTSTART:20260110T090000Z",
        `DTSTART;TZID=${tzid}:20260110T090000`
      );
      const [preview] = parseIcsEvents(rawIcs);
      const out = patchIcsForEvent(rawIcs, calendarPreviewToDbEvent(preview, "acc-1", "caldav"));
      expect(lineFor(out, "DTSTART")).toBe(`DTSTART;TZID=${tzid}:20260110T090000`);
    }
  });

  test("writes UTC for a zone name no parameter value can hold", () => {
    for (const zone of ['Custom "Zone"', 'Zone",Other', "Zone\u0007"]) {
      const event = buildEvent({
        startTimezone: zone,
        endTimezone: zone,
        excludedDates: [Date.UTC(2026, 0, 17, 9, 0, 0)]
      });
      const out = patchIcsForEvent(BASE_ICS, event);
      expect(lineFor(out, "DTSTART")).toBe("DTSTART:20260110T090000Z");
      expect(lineFor(out, "DTEND")).toBe("DTEND:20260110T093000Z");
      expect(lineFor(out, "EXDATE")).toBe("EXDATE:20260117T090000Z");
    }
  });

  test("writes UTC times with a Z instead of a TZID", () => {
    const event = buildEvent({
      startTimezone: "UTC",
      endTimezone: "UTC",
      excludedDates: [Date.UTC(2026, 0, 17, 9, 0, 0)]
    });
    const out = patchIcsForEvent(BASE_ICS, event);
    expect(lineFor(out, "DTSTART")).toBe("DTSTART:20260110T090000Z");
    expect(lineFor(out, "DTEND")).toBe("DTEND:20260110T093000Z");
    expect(lineFor(out, "EXDATE")).toBe("EXDATE:20260117T090000Z");
  });

  test("replaces RRULE on truncation", () => {
    const event = buildEvent({ recurrenceRule: "FREQ=WEEKLY;BYDAY=MO;UNTIL=20260201T090000Z" });
    const out = patchIcsForEvent(BASE_ICS, event);
    expect(out).toContain("RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20260201T090000Z");
    expect(out).not.toContain("RRULE:FREQ=WEEKLY;BYDAY=MO\r");
  });

  test("updates SUMMARY/DTSTART and bumps SEQUENCE on an edit", () => {
    const event = buildEvent({
      summary: "Weekly sync (moved)",
      startAtMs: Date.UTC(2026, 0, 10, 10, 0, 0)
    });
    const out = patchIcsForEvent(BASE_ICS, event);
    expect(out).toContain("SUMMARY:Weekly sync (moved)");
    expect(out).toContain("DTSTART:20260110T100000Z");
    expect(out).toContain("SEQUENCE:4");
    expect(out).not.toContain("SEQUENCE:3");
  });

  test("sets PARTSTAT on the user's attendee only", () => {
    const event = buildEvent({ myAttendeeEmail: "me@example.test", myPartstat: "ACCEPTED" });
    const out = patchIcsForEvent(BASE_ICS, event);
    expect(lineFor(out, "me@example.test")).toContain("PARTSTAT=ACCEPTED");
    expect(lineFor(out, "other@example.test")).toContain("PARTSTAT=DECLINED");
  });

  test("sets PARTSTAT on an attendee whose quoted name holds a colon or semicolon", () => {
    const rawIcs = BASE_ICS.replace(
      "ATTENDEE;CN=Me;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:me@example.test",
      'ATTENDEE;CN="Me: A; B";PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:me@example.test'
    );
    const event = buildEvent({ myAttendeeEmail: "me@example.test", myPartstat: "ACCEPTED" });
    const out = patchIcsForEvent(rawIcs, event);
    expect(lineFor(out, "me@example.test")).toBe(
      'ATTENDEE;CN="Me: A; B";PARTSTAT=ACCEPTED;RSVP=TRUE:mailto:me@example.test'
    );
  });

  test("matches the attendee address exactly, not as a substring", () => {
    const icsSub = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:evt-2@example.test",
      "DTSTART:20260110T090000Z",
      "SUMMARY:Sub",
      "ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:team-a@example.test",
      "END:VEVENT",
      "END:VCALENDAR"
    ].join("\r\n");
    // "a@example.test" is a substring of "team-a@example.test" — the old
    // includes() check would have wrongly stamped this attendee.
    const event = buildEvent({
      eventUid: "evt-2@example.test",
      myAttendeeEmail: "a@example.test",
      myPartstat: "ACCEPTED"
    });
    const out = patchIcsForEvent(icsSub, event);
    expect(lineFor(out, "team-a@example.test")).toContain("PARTSTAT=NEEDS-ACTION");
    expect(out).not.toContain("PARTSTAT=ACCEPTED");
  });

  test("preserves nested VALARM SUMMARY/DESCRIPTION when patching the event's own", () => {
    const icsWithAlarms = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:evt-alarm@example.test",
      "DTSTART:20260110T090000Z",
      "SUMMARY:Event Title",
      "DESCRIPTION:Event body",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "TRIGGER:-PT15M",
      "DESCRIPTION:Alarm reminder text",
      "END:VALARM",
      "BEGIN:VALARM",
      "ACTION:EMAIL",
      "TRIGGER:-PT1H",
      "SUMMARY:Alarm email subject",
      "DESCRIPTION:Alarm email body",
      "END:VALARM",
      "END:VEVENT",
      "END:VCALENDAR"
    ].join("\r\n");
    const event = buildEvent({
      eventUid: "evt-alarm@example.test",
      summary: "New Title",
      description: "New body"
    });
    const out = patchIcsForEvent(icsWithAlarms, event);
    // Event's own fields updated...
    expect(out).toContain("SUMMARY:New Title");
    expect(out).toContain("DESCRIPTION:New body");
    expect(out).not.toContain("SUMMARY:Event Title");
    expect(out).not.toContain("DESCRIPTION:Event body");
    // ...while both alarms keep their own SUMMARY/DESCRIPTION.
    expect(out).toContain("DESCRIPTION:Alarm reminder text");
    expect(out).toContain("SUMMARY:Alarm email subject");
    expect(out).toContain("DESCRIPTION:Alarm email body");
    expect(out.match(/BEGIN:VALARM/g)?.length).toBe(2);
  });

  test("refreshes LAST-MODIFIED / DTSTAMP", () => {
    const out = patchIcsForEvent(BASE_ICS, buildEvent());
    expect(out).not.toContain("LAST-MODIFIED:20260105T120000Z");
    expect(out).not.toContain("DTSTAMP:20260101T090000Z");
    expect(out).toContain("LAST-MODIFIED:");
  });

  test("falls back to full serialization when no rawIcs exists", () => {
    const out = patchIcsForEvent(undefined, buildEvent());
    expect(out).toContain("BEGIN:VCALENDAR");
    expect(out).toContain("UID:evt-1@example.test");
  });
});

describe("calendarEventToIcs", () => {
  test("round-trips a zoned event to the wall time it was created with", () => {
    const start = Date.UTC(2026, 6, 10, 7, 0, 0);
    const out = calendarEventToIcs(
      buildEvent({
        startAtMs: start,
        endAtMs: start + 60 * 60 * 1000,
        startTimezone: "Europe/Berlin",
        endTimezone: "Europe/Berlin",
        recurrenceRule: undefined
      })
    );
    expect(lineFor(out, "DTSTART")).toBe("DTSTART;TZID=Europe/Berlin:20260710T090000");
    expect(lineFor(out, "DTEND")).toBe("DTEND;TZID=Europe/Berlin:20260710T100000");
  });

  test("names a Windows zone by its IANA id", () => {
    const out = calendarEventToIcs(
      buildEvent({ startTimezone: "W. Europe Standard Time", recurrenceRule: undefined })
    );
    expect(lineFor(out, "DTSTART")).toBe("DTSTART;TZID=Europe/Berlin:20260110T100000");
  });

  test("falls back to UTC for a zone that cannot be resolved", () => {
    const out = calendarEventToIcs(
      buildEvent({
        startTimezone: "Not/AZone",
        excludedDates: [Date.UTC(2026, 0, 17, 9, 0, 0)]
      })
    );
    expect(lineFor(out, "DTSTART")).toBe("DTSTART:20260110T090000Z");
    expect(lineFor(out, "EXDATE")).toBe("EXDATE:20260117T090000Z");
  });

  test("writes an all-day event as dates", () => {
    const start = Date.UTC(2026, 0, 10);
    const out = calendarEventToIcs(
      buildEvent({ allDay: true, startAtMs: start, endAtMs: start + 24 * 60 * 60 * 1000 })
    );
    expect(lineFor(out, "DTSTART")).toBe("DTSTART;VALUE=DATE:20260110");
    expect(lineFor(out, "DTEND")).toBe("DTEND;VALUE=DATE:20260111");
  });
});

describe("escapeIcsText", () => {
  test("escapes every kind of line break", () => {
    expect(escapeIcsText("one\r\ntwo\nthree\rfour")).toBe("one\\ntwo\\nthree\\nfour");
  });
});

describe("toIcsParamText", () => {
  test("leaves text a bare parameter value can hold alone", () => {
    expect(toIcsParamText("Jane Example")).toBe("Jane Example");
    expect(toIcsParamText("Zoë O'Example")).toBe("Zoë O'Example");
    expect(toIcsParamText("CORP\\jane")).toBe("CORP\\jane");
  });

  test("quotes text that holds a separator", () => {
    expect(toIcsParamText("Example, Jane")).toBe('"Example, Jane"');
    expect(toIcsParamText("Sales: North")).toBe('"Sales: North"');
    expect(toIcsParamText("Example; Jane")).toBe('"Example; Jane"');
  });

  test("replaces what no parameter value can hold", () => {
    expect(toIcsParamText('Jane "JJ" Example')).toBe("Jane 'JJ' Example");
    expect(toIcsParamText('Sales: "North"')).toBe("\"Sales: 'North'\"");
    expect(toIcsParamText("Jane\r\nExample")).toBe("Jane  Example");
  });

  test("doubles a caret so RFC 6868 readers keep it", () => {
    expect(toIcsParamText("Up^next")).toBe("Up^^next");
  });
});

describe("foldLine", () => {
  test("folds at 75 characters with a leading space on continuation lines", () => {
    const folded = foldLine(`SUMMARY:${"a".repeat(150)}`);
    const parts = folded.split("\r\n");
    expect(parts[0]).toHaveLength(75);
    expect(parts.slice(1).every((part) => part.startsWith(" ") && part.length <= 75)).toBe(true);
    expect(parts.map((part, index) => (index === 0 ? part : part.slice(1))).join("")).toBe(
      `SUMMARY:${"a".repeat(150)}`
    );
  });

  test("leaves a line of exactly 75 octets alone", () => {
    const line = "a".repeat(75);
    expect(foldLine(line)).toBe(line);
    expect(foldLine("")).toBe("");
  });

  test("counts octets, not characters, and never folds inside a character", () => {
    const line = `SUMMARY:${"\u00fc".repeat(60)}\u{1F389}${"b".repeat(40)}`;
    const parts = foldLine(line).split("\r\n");
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts) {
      expect(Buffer.byteLength(part, "utf8")).toBeLessThanOrEqual(75);
      // A character cut in half would come back as U+FFFD.
      expect(Buffer.from(part, "utf8").toString("utf8")).toBe(part);
      expect(part).not.toContain("\ufffd");
    }
    expect(parts.map((part, index) => (index === 0 ? part : part.slice(1))).join("")).toBe(line);
  });
});

describe("parseIcsLastModified", () => {
  test("reads LAST-MODIFIED in preference to DTSTAMP", () => {
    expect(parseIcsLastModified(BASE_ICS)).toBe(Date.UTC(2026, 0, 5, 12, 0, 0));
  });

  test("falls back to DTSTAMP when LAST-MODIFIED is absent", () => {
    const ics = BASE_ICS.replace("LAST-MODIFIED:20260105T120000Z\r\n", "");
    expect(parseIcsLastModified(ics)).toBe(Date.UTC(2026, 0, 1, 9, 0, 0));
  });

  test("ignores a VTIMEZONE's LAST-MODIFIED and reads the VEVENT's", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VTIMEZONE",
      "TZID:Europe/Berlin",
      "LAST-MODIFIED:20200101T000000Z",
      "END:VTIMEZONE",
      "BEGIN:VEVENT",
      "UID:evt-tz@example.test",
      "DTSTART:20260110T090000Z",
      "SUMMARY:TZ",
      "LAST-MODIFIED:20260105T120000Z",
      "END:VEVENT",
      "END:VCALENDAR"
    ].join("\r\n");
    expect(parseIcsLastModified(ics)).toBe(Date.UTC(2026, 0, 5, 12, 0, 0));
  });
});
