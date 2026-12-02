import { describe, expect, test } from "bun:test";
import { parseIcsEvents } from "./calendar";
import { unfoldCalendarIcs } from "./calendarIcs";
import { buildCalendarReplyPayload } from "./calendarReply";
import type { Account, CalendarEvent } from "./data";

function buildAccount(): Account {
  return {
    id: "acc-1",
    name: "Paul",
    email: "paul@example.test",
    avatar: "",
    settings: {},
    imap: { host: "imap.example.test", port: 993, secure: true, user: "paul", password: "pw" },
    smtp: { host: "smtp.example.test", port: 465, secure: true, user: "paul", password: "pw" }
  };
}

function buildEvent(attendeeParams = "CN=Paul;PARTSTAT=NEEDS-ACTION;RSVP=TRUE"): CalendarEvent {
  const rawIcs = [
    "BEGIN:VCALENDAR",
    "METHOD:REQUEST",
    "BEGIN:VEVENT",
    "UID:event-1@example.test",
    "SUMMARY:Team Meeting",
    "DTSTART:20260601T100000Z",
    "ORGANIZER;CN=Alice:mailto:alice@example.test",
    `ATTENDEE;${attendeeParams}:mailto:paul@example.test`,
    "END:VEVENT",
    "END:VCALENDAR"
  ].join("\r\n");

  return {
    id: "cal-1",
    accountId: "acc-1",
    eventUid: "event-1@example.test",
    summary: "Team Meeting",
    startAtMs: Date.UTC(2026, 5, 1, 10, 0, 0),
    allDay: false,
    sourceType: "email",
    rawIcs,
    myAttendeeEmail: "paul@example.test",
    createdAtMs: 1,
    updatedAtMs: 1
  };
}

describe("calendar reply payload", () => {
  test("builds a reply email and ICS attachment payload", () => {
    const payload = buildCalendarReplyPayload(buildAccount(), buildEvent(), "ACCEPTED");

    expect(payload.to).toBe("alice@example.test");
    expect(payload.subject).toContain("Accepted");
    expect(payload.attendeeEmail).toBe("paul@example.test");
    expect(payload.ics).toContain("METHOD:REPLY");
    expect(payload.ics).toContain("PARTSTAT=ACCEPTED");
    expect(payload.ics).toContain("UID:event-1@example.test");
  });

  test("builds an occurrence-scoped reply with recurrence id", () => {
    const occurrenceStartAtMs = Date.UTC(2026, 5, 15, 10, 0, 0);
    const payload = buildCalendarReplyPayload(buildAccount(), buildEvent(), "DECLINED", {
      scope: "occurrence",
      occurrenceStartAtMs
    });

    expect(payload.ics).toContain("PARTSTAT=DECLINED");
    expect(payload.ics).toContain("DTSTART:20260615T100000Z");
    expect(payload.ics).toContain("RECURRENCE-ID:20260615T100000Z");
  });

  test("quotes an attendee name that holds a separator", () => {
    for (const name of ["Example, Paul", "Paul: Home", "Example; Paul"]) {
      const payload = buildCalendarReplyPayload(
        buildAccount(),
        buildEvent(`CN="${name}";PARTSTAT=NEEDS-ACTION;RSVP=TRUE`),
        "ACCEPTED"
      );

      expect(unfoldCalendarIcs(payload.ics)).toContain(
        `ATTENDEE;CN="${name}";PARTSTAT=ACCEPTED;RSVP=FALSE:mailto:paul@example.test`
      );
      const [reply] = parseIcsEvents(payload.ics);
      expect(reply.attendeeDetails).toEqual([
        expect.objectContaining({ name, email: "paul@example.test", partstat: "ACCEPTED" })
      ]);
    }
  });

  test("keeps a line break in the invitation's attendee name out of the reply", () => {
    const payload = buildCalendarReplyPayload(
      buildAccount(),
      buildEvent("CN=Paul^nX-INJECTED;PARTSTAT=NEEDS-ACTION;RSVP=TRUE"),
      "ACCEPTED"
    );

    expect(unfoldCalendarIcs(payload.ics)).toContain(
      "ATTENDEE;CN=Paul X-INJECTED;PARTSTAT=ACCEPTED;RSVP=FALSE:mailto:paul@example.test"
    );
  });

  test("keeps a backslash in the attendee name", () => {
    const payload = buildCalendarReplyPayload(
      buildAccount(),
      buildEvent("CN=CORP\\nancy;PARTSTAT=NEEDS-ACTION;RSVP=TRUE"),
      "ACCEPTED"
    );

    expect(unfoldCalendarIcs(payload.ics)).toContain(
      "ATTENDEE;CN=CORP\\nancy;PARTSTAT=ACCEPTED;RSVP=FALSE:mailto:paul@example.test"
    );
    expect(parseIcsEvents(payload.ics)[0].attendeeDetails?.[0].name).toBe("CORP\\nancy");
  });

  test("folds at 75 octets without splitting a character", () => {
    const summary = "Planung 🗓 für das Büro ".repeat(8).trim();
    const payload = buildCalendarReplyPayload(
      buildAccount(),
      { ...buildEvent(), summary },
      "ACCEPTED"
    );

    const encoder = new TextEncoder();
    for (const line of payload.ics.split("\r\n")) {
      expect(encoder.encode(line).length).toBeLessThanOrEqual(75);
      expect(line).not.toContain("�");
    }
    expect(parseIcsEvents(payload.ics)[0].summary).toBe(summary);
  });

  test("falls back to the account name, quoted when it holds a separator", () => {
    const payload = buildCalendarReplyPayload(
      { ...buildAccount(), name: "Paul: Home" },
      buildEvent("PARTSTAT=NEEDS-ACTION;RSVP=TRUE"),
      "ACCEPTED"
    );

    expect(unfoldCalendarIcs(payload.ics)).toContain(
      'ATTENDEE;CN="Paul: Home";PARTSTAT=ACCEPTED;RSVP=FALSE:mailto:paul@example.test'
    );
  });
});
