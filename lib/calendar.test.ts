import { describe, expect, test } from "bun:test";
import {
  buildCalendarRecurrenceSummary,
  formatCalendarEventDate,
  formatCalendarEventRange,
  parseIcsEvents,
  parseIcsInvite,
  type ParseIcsOptions
} from "./calendar";

function runBunInSubprocess(evalSource: string, timeZone: string) {
  const result = Bun.spawnSync({
    cmd: ["bun", "-e", evalSource],
    cwd: process.cwd(),
    env: { ...process.env, TZ: timeZone },
    stdout: "pipe",
    stderr: "pipe"
  });
  return {
    exitCode: result.exitCode,
    stdout: Buffer.from(result.stdout).toString("utf8").trim(),
    stderr: Buffer.from(result.stderr).toString("utf8").trim()
  };
}

function parseIcsEventInSubprocess(ics: string, timeZone: string, options?: ParseIcsOptions) {
  return runBunInSubprocess(
    `
    import { parseIcsEvents } from "./lib/calendar";
    const ics = ${JSON.stringify(ics)};
    const event = parseIcsEvents(ics${options ? `, ${JSON.stringify(options)}` : ""})[0];
    process.stdout.write(JSON.stringify({
      startIso: event?.start?.toISOString(),
      startTimezone: event?.startTimezone,
      endIso: event?.end?.toISOString(),
      endTimezone: event?.endTimezone
    }));
  `,
    timeZone
  );
}

function parseIcsUidInSubprocess(ics: string, timeZone: string) {
  return runBunInSubprocess(
    `
    import { parseIcsInvite } from "./lib/calendar";
    process.stdout.write(parseIcsInvite(${JSON.stringify(ics)}).events[0]?.uid ?? "");
  `,
    timeZone
  );
}

describe("buildCalendarRecurrenceSummary", () => {
  test("orders start before until for recurring events", () => {
    const summary = buildCalendarRecurrenceSummary({
      allDay: false,
      start: new Date("2026-03-11T10:00:00.000Z"),
      startTimezone: "Europe/Berlin",
      recurrenceRule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=WE;UNTIL=20260902T090000Z"
    });

    expect(summary).toContain("Every 2 weeks on Wednesday, starting");
    expect(summary).toContain("until");
    expect(summary?.indexOf("starting")).toBeLessThan(summary?.indexOf("until") ?? 0);
  });

  test("formats the until date through the account dateFormat, not rrule's English text", () => {
    const summary = buildCalendarRecurrenceSummary(
      {
        allDay: false,
        start: new Date("2026-03-11T10:00:00.000Z"),
        startTimezone: "Europe/Berlin",
        recurrenceRule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=WE;UNTIL=20260506T133000Z"
      },
      "dmy"
    );
    // en-GB (dmy) renders day before month; we explicitly do not want
    // rrule.js's "May 6, 2026" en-US text to leak through.
    expect(summary).toMatch(/until\s+6\s+May\s+2026/);
    expect(summary).not.toMatch(/until\s+May\s+6/);
  });

  test("starting date also follows the account dateFormat", () => {
    const summary = buildCalendarRecurrenceSummary(
      {
        allDay: false,
        start: new Date("2026-03-11T10:00:00.000Z"),
        startTimezone: "Europe/Berlin",
        recurrenceRule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=WE;UNTIL=20260506T133000Z"
      },
      "dmy"
    );
    expect(summary).toMatch(/starting\s+11\s+Mar/);
  });

  test("ymd renders true YYYY-MM-DD, not a short-month locale fallback", () => {
    const summary = buildCalendarRecurrenceSummary(
      {
        allDay: false,
        start: new Date("2026-03-11T10:00:00.000Z"),
        startTimezone: "Europe/Berlin",
        recurrenceRule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=WE;UNTIL=20260506T133000Z"
      },
      "ymd"
    );
    expect(summary).toMatch(/starting\s+2026-03-11/);
    expect(summary).toMatch(/until\s+2026-05-06/);
    expect(summary).not.toMatch(/Mar 11/);
  });
});

describe("formatCalendarEventRange ymd", () => {
  test("emits YYYY-MM-DD with 24h time for ymd preset", () => {
    const start = new Date(Date.UTC(2026, 2, 11, 14, 30, 0));
    const end = new Date(Date.UTC(2026, 2, 11, 15, 15, 0));
    const range = formatCalendarEventRange(start, end, {
      startTimeZone: "Europe/Berlin",
      dateFormat: "ymd"
    });
    expect(range).toContain("2026-03-11");
    expect(range).toContain("15:30");
    expect(range).toContain("16:15");
    expect(range).not.toMatch(/Mar 11/);
  });

  test("resolves Windows timezone names like 'W. Europe Standard Time'", () => {
    const start = new Date(Date.UTC(2026, 2, 11, 14, 30, 0));
    const range = formatCalendarEventRange(start, undefined, {
      startTimeZone: "W. Europe Standard Time",
      dateFormat: "ymd"
    });
    expect(range).toContain("2026-03-11");
  });
});

describe("formatAccountIntl ymd time options", () => {
  test("renders seconds when options.second is set", async () => {
    const { formatAccountIntl } = await import("./dateFormatting");
    const date = new Date(Date.UTC(2026, 2, 11, 14, 30, 45));
    const out = formatAccountIntl(date, "ymd", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      timeZone: "UTC"
    });
    expect(out).toContain("2026-03-11");
    expect(out).toMatch(/14:30:45/);
  });

  test("respects hour12 when requested", async () => {
    const { formatAccountIntl } = await import("./dateFormatting");
    const date = new Date(Date.UTC(2026, 2, 11, 14, 30, 0));
    const out = formatAccountIntl(date, "ymd", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
      timeZone: "UTC"
    });
    expect(out).toContain("2026-03-11");
    expect(out).toMatch(/p\.?\s?m\.?/i);
  });
});

describe("formatCalendarEventRange", () => {
  test("omits the repeated date when the event starts and ends on the same day", () => {
    const start = new Date(Date.UTC(2026, 3, 14, 15, 15, 0));
    const end = new Date(Date.UTC(2026, 3, 14, 15, 45, 0));

    const formattedStart = formatCalendarEventDate(start, { timeZone: "Europe/Berlin" });
    const formattedEnd = formatCalendarEventDate(end, { timeZone: "Europe/Berlin" });
    const endTimeOnly = new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
      timeZone: "Europe/Berlin"
    }).format(end);

    expect(
      formatCalendarEventRange(start, end, { startTimeZone: "Europe/Berlin" })
    ).toBe(`${formattedStart} – ${endTimeOnly}`);
    expect(formattedEnd).not.toBe(endTimeOnly);
  });

  test("keeps the second date when the event spans multiple days", () => {
    const start = new Date(Date.UTC(2026, 3, 14, 15, 15, 0));
    const end = new Date(Date.UTC(2026, 3, 15, 15, 45, 0));

    const formattedStart = formatCalendarEventDate(start, { timeZone: "Europe/Berlin" });
    const formattedEnd = formatCalendarEventDate(end, { timeZone: "Europe/Berlin" });

    expect(
      formatCalendarEventRange(start, end, { startTimeZone: "Europe/Berlin" })
    ).toBe(`${formattedStart} – ${formattedEnd}`);
  });

  test("respects the account dateFormat preset (DD/MM vs MM/DD)", () => {
    const date = new Date(Date.UTC(2026, 2, 11, 14, 30, 0));
    const dmy = formatCalendarEventDate(date, { timeZone: "UTC", dateFormat: "dmy" });
    const mdy = formatCalendarEventDate(date, { timeZone: "UTC", dateFormat: "mdy" });
    // en-GB style puts day before month; en-US style puts month before day.
    // The exact short month/weekday formatting is locale-dependent, so we
    // assert the day-vs-month ordering rather than the full string.
    expect(dmy).toMatch(/\b11\b.*\b(March|Mar)\b/);
    expect(mdy).toMatch(/\b(March|Mar)\b.*\b11\b/);
  });
});

describe("parseIcsEvents", () => {
  test("applies standalone VEVENT TZID to floating date-times", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:standalone-tzid@example.test",
      "DTSTART:20260330T073000",
      "DTEND:20260330T073000",
      "TZID:Europe/Berlin",
      "END:VEVENT",
      "END:VCALENDAR"
    ].join("\r\n");

    const [event] = parseIcsEvents(ics);
    expect(event?.start?.toISOString()).toBe("2026-03-30T05:30:00.000Z");
    expect(event?.end?.toISOString()).toBe("2026-03-30T05:30:00.000Z");
    expect(event?.startTimezone).toBe("Europe/Berlin");
    expect(event?.endTimezone).toBe("Europe/Berlin");
  });

  test("parses standalone VEVENT TZID consistently across process time zones", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:standalone-tzid@example.test",
      "DTSTART:20260330T073000",
      "DTEND:20260330T073000",
      "TZID:Europe/Berlin",
      "END:VEVENT",
      "END:VCALENDAR"
    ].join("\r\n");

    const utc = parseIcsEventInSubprocess(ics, "UTC");
    const berlin = parseIcsEventInSubprocess(ics, "Europe/Berlin");

    expect(utc.exitCode).toBe(0);
    expect(berlin.exitCode).toBe(0);
    expect(utc.stderr).toBe("");
    expect(berlin.stderr).toBe("");
    expect(utc.stdout).toBe(
      JSON.stringify({
        startIso: "2026-03-30T05:30:00.000Z",
        startTimezone: "Europe/Berlin",
        endIso: "2026-03-30T05:30:00.000Z",
        endTimezone: "Europe/Berlin"
      })
    );
    expect(berlin.stdout).toBe(utc.stdout);
  });

  function buildEventIcs(...eventLines: string[]) {
    return [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:quoted-params@example.test",
      ...eventLines,
      "END:VEVENT",
      "END:VCALENDAR"
    ].join("\r\n");
  }

  test("reads quoted names that hold a colon or semicolon", () => {
    const [event] = parseIcsEvents(
      buildEventIcs(
        "DTSTART:20260601T100000Z",
        'ORGANIZER;CN="Sales: North":mailto:sales@example.test',
        'ATTENDEE;CN="Example; Jane";PARTSTAT=ACCEPTED;RSVP=TRUE:mailto:jane@example.test'
      )
    );

    expect(event?.organizer).toBe("Sales: North");
    expect(event?.organizerEmail).toBe("sales@example.test");
    expect(event?.attendeeDetails).toEqual([
      expect.objectContaining({
        name: "Example; Jane",
        email: "jane@example.test",
        partstat: "ACCEPTED",
        rsvp: true
      })
    ]);
  });

  test("reads the organizer of an invitation sent on someone's behalf", () => {
    const [event] = parseIcsEvents(
      buildEventIcs(
        "DTSTART:20260601T100000Z",
        'ORGANIZER;SENT-BY="mailto:assistant@example.test";CN=Jane Example:mailto:jane@example.test'
      )
    );

    expect(event?.organizer).toBe("Jane Example");
    expect(event?.organizerEmail).toBe("jane@example.test");
  });

  test("reads a start time whose quoted zone name holds a colon", () => {
    const zone = "(UTC+01:00) Amsterdam, Berlin, Bern, Rome, Stockholm, Vienna";
    const [event] = parseIcsEvents(buildEventIcs(`DTSTART;TZID="${zone}":20260601T100000`));

    expect(event?.startTimezone).toBe("Europe/Berlin");
    expect(event?.start?.toISOString()).toBe("2026-06-01T08:00:00.000Z");
  });

  test("reads a backslash in a name as part of it, except in the escapes older invitations wrote", () => {
    const names: Array<[written: string, read: string]> = [
      ["CORP\\nancy", "CORP\\nancy"],
      ["CORP\\jane", "CORP\\jane"],
      ["Example\\, Jane", "Example, Jane"],
      ["CORP\\\\jane", "CORP\\jane"]
    ];
    for (const [written, read] of names) {
      const [event] = parseIcsEvents(
        buildEventIcs(
          "DTSTART:20260601T100000Z",
          `ORGANIZER;CN=${written}:mailto:owner@example.test`,
          `ATTENDEE;CN=${written};PARTSTAT=ACCEPTED:mailto:jane@example.test`
        )
      );
      expect(event?.organizer).toBe(read);
      expect(event?.attendeeDetails?.[0].name).toBe(read);
    }
  });

  test("reads the caret escapes of RFC 6868 in a name", () => {
    const [event] = parseIcsEvents(
      buildEventIcs(
        "DTSTART:20260601T100000Z",
        "ORGANIZER;CN=Lee ^'LJ^' Example ^^n:mailto:lee@example.test"
      )
    );

    expect(event?.organizer).toBe('Lee "LJ" Example ^n');
  });
});

describe("parseIcsInvite without UID", () => {
  const uidlessIcs = (overrides: { summary?: string; start?: string; end?: string } = {}) =>
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "METHOD:PUBLISH",
      "BEGIN:VEVENT",
      "CREATED:20260301T100000",
      `SUMMARY:${overrides.summary ?? "Dental check-up"}`,
      `DTSTART:${overrides.start ?? "20260305T083000"}`,
      `DTEND:${overrides.end ?? "20260305T093000"}`,
      "LOCATION:Example Practice\\, 1 Example Street",
      "END:VEVENT",
      "END:VCALENDAR"
    ].join("\r\n");

  test("derives a stable UID so the event is not dropped", () => {
    const [event] = parseIcsInvite(uidlessIcs()).events;
    expect(event?.uid).toMatch(/^noctua-derived-[0-9a-f]{14}$/);
    expect(event?.summary).toBe("Dental check-up");
    expect(parseIcsInvite(uidlessIcs()).events[0]?.uid).toBe(event!.uid!);
  });

  test("changes the derived UID when start, end or summary change", () => {
    const base = parseIcsInvite(uidlessIcs()).events[0]?.uid;
    expect(parseIcsInvite(uidlessIcs({ start: "20260306T083000" })).events[0]?.uid).not.toBe(base);
    expect(parseIcsInvite(uidlessIcs({ end: "20260305T100000" })).events[0]?.uid).not.toBe(base);
    expect(parseIcsInvite(uidlessIcs({ summary: "Follow-up" })).events[0]?.uid).not.toBe(base);
  });

  test("derives the same UID in every process time zone", () => {
    const berlin = parseIcsUidInSubprocess(uidlessIcs(), "Europe/Berlin");
    const tokyo = parseIcsUidInSubprocess(uidlessIcs(), "Asia/Tokyo");
    expect(berlin.exitCode).toBe(0);
    expect(tokyo.exitCode).toBe(0);
    expect(berlin.stdout).toMatch(/^noctua-derived-[0-9a-f]{14}$/);
    expect(tokyo.stdout).toBe(berlin.stdout);
  });

  test("keeps an explicit UID untouched", () => {
    const ics = uidlessIcs().replace("BEGIN:VEVENT", "BEGIN:VEVENT\r\nUID:given-uid@example.test");
    expect(parseIcsInvite(ics).events[0]?.uid).toBe("given-uid@example.test");
  });

  test("leaves the UID empty when there is no DTSTART to identify the event", () => {
    const ics = uidlessIcs().replace(/DTSTART:[^\r]+\r\n/, "");
    expect(parseIcsInvite(ics).events[0]?.uid).toBeUndefined();
  });
});

describe("parseIcsEvents with a default time zone", () => {
  const floatingIcs = (lines: string[] = []) =>
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:floating@example.test",
      "SUMMARY:Dental check-up",
      "DTSTART:20261105T083000",
      "DTEND:20261105T093000",
      ...lines,
      "END:VEVENT",
      "END:VCALENDAR"
    ].join("\r\n");
  const berlin: ParseIcsOptions = { defaultTimeZone: "Europe/Berlin" };

  test("resolves floating date-times in the default zone whatever the process zone is", () => {
    const utc = parseIcsEventInSubprocess(floatingIcs(), "UTC", berlin);
    const tokyo = parseIcsEventInSubprocess(floatingIcs(), "Asia/Tokyo", berlin);
    expect(utc.exitCode).toBe(0);
    expect(tokyo.exitCode).toBe(0);
    expect(utc.stdout).toBe(
      JSON.stringify({
        startIso: "2026-11-05T07:30:00.000Z",
        startTimezone: "Europe/Berlin",
        endIso: "2026-11-05T08:30:00.000Z",
        endTimezone: "Europe/Berlin"
      })
    );
    expect(tokyo.stdout).toBe(utc.stdout);
  });

  test("keeps the process zone without a default, and ignores an unknown default", () => {
    const plain = parseIcsEventInSubprocess(floatingIcs(), "Asia/Tokyo");
    const unknown = parseIcsEventInSubprocess(floatingIcs(), "Asia/Tokyo", {
      defaultTimeZone: "Mars/Olympus"
    });
    expect(JSON.parse(plain.stdout).startIso).toBe("2026-11-04T23:30:00.000Z");
    expect(JSON.parse(plain.stdout).startTimezone).toBeUndefined();
    expect(unknown.stdout).toBe(plain.stdout);
  });

  test("leaves TZID and UTC values to their own zone", () => {
    const [withTzid] = parseIcsEvents(
      floatingIcs().replace("DTSTART:20261105T083000", "DTSTART;TZID=America/New_York:20261105T083000"),
      berlin
    );
    expect(withTzid?.start?.toISOString()).toBe("2026-11-05T13:30:00.000Z");
    expect(withTzid?.startTimezone).toBe("America/New_York");

    const [utcValue] = parseIcsEvents(
      floatingIcs().replace("DTSTART:20261105T083000", "DTSTART:20261105T083000Z"),
      berlin
    );
    expect(utcValue?.start?.toISOString()).toBe("2026-11-05T08:30:00.000Z");
    expect(utcValue?.startTimezone).toBe("UTC");
  });

  test("does not touch all-day dates", () => {
    const [event] = parseIcsEvents(
      floatingIcs()
        .replace("DTSTART:20261105T083000", "DTSTART;VALUE=DATE:20261105")
        .replace("DTEND:20261105T093000", "DTEND;VALUE=DATE:20261106"),
      berlin
    );
    expect(event?.allDay).toBe(true);
    expect(event?.start?.toISOString()).toBe("2026-11-05T00:00:00.000Z");
    expect(event?.startTimezone).toBeUndefined();
  });

  test("resolves floating EXDATE values in the same zone as the start", () => {
    const exdate = parseIcsEventInSubprocess(
      floatingIcs(["RRULE:FREQ=WEEKLY", "EXDATE:20261112T083000"]),
      "UTC",
      berlin
    );
    expect(exdate.exitCode).toBe(0);
    const [event] = parseIcsEvents(
      floatingIcs(["RRULE:FREQ=WEEKLY", "EXDATE:20261112T083000"]),
      berlin
    );
    expect(event?.excludedDates?.map((date) => date.toISOString())).toEqual([
      "2026-11-12T07:30:00.000Z"
    ]);
  });
});
