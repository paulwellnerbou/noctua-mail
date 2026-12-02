import { randomUUID } from "crypto";
import { describe, expect, test } from "bun:test";
import type { Account, CalendarEvent } from "@/lib/data";
import { createMcpAccessToken, type SessionData } from "@/lib/auth";
import { dbModulePromise } from "@/lib/testDbHarness";

const {
  getCalendarEventById,
  insertMcpToken,
  listCalendarReminders,
  softDeleteCalendarEvent,
  upsertAccount,
  upsertCalendarEvent
} = await dbModulePromise;
const { POST } = await import("./route");

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const USER_ID = "user-mcp-calendar";

// Far enough ahead that reminders, which need an upcoming event, stay valid.
const FUTURE_YEAR = 2035;

function buildAccount(accountId: string, timeZone: string | null): Account {
  return {
    id: accountId,
    name: "MCP Calendar Test",
    email: "owner@example.test",
    avatar: "",
    imap: {
      host: "imap.example.test",
      port: 993,
      secure: true,
      user: "owner@example.test",
      password: "secret-imap"
    },
    smtp: {
      host: "smtp.example.test",
      port: 465,
      secure: true,
      user: "owner@example.test",
      password: "secret-smtp"
    },
    settings: timeZone ? { calendar: { timeZone } } : undefined
  };
}

function buildEvent(accountId: string, overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  const start = Date.UTC(2025, 9, 22, 12, 0, 0);
  return {
    id: `cal-${randomUUID()}`,
    accountId,
    eventUid: `${randomUUID()}@example.test`,
    summary: "Event",
    startAtMs: start,
    endAtMs: start + HOUR_MS,
    allDay: false,
    sourceType: "local",
    createdAtMs: start,
    updatedAtMs: start,
    ...overrides
  };
}

type ToolBody = {
  result?: {
    isError?: boolean;
    content?: Array<{ type?: string; text?: string }>;
    structuredContent?: Record<string, any>;
  };
};

async function setup(timeZone: string | null = "Europe/Berlin", userId = USER_ID) {
  const accountId = `acc-mcp-calendar-${randomUUID()}`;
  const account = buildAccount(accountId, timeZone);
  await upsertAccount(account);

  const createToken = async (tokenUserId: string) => {
    const session: SessionData = {
      userId: tokenUserId,
      accountId,
      role: "user",
      exp: Math.floor(Date.now() / 1000) + 60 * 60,
      imap: { user: "owner@example.test", pass: "secret-imap" },
      smtp: { user: "owner@example.test", pass: "secret-smtp" }
    };
    const tokenId = randomUUID();
    const { rawToken, tokenHash, tokenSuffix } = createMcpAccessToken({
      tokenId,
      session,
      account,
      expiresAt: null
    });
    await insertMcpToken({
      id: tokenId,
      accountId,
      createdByUserId: tokenUserId,
      label: `Token ${tokenId}`,
      tokenHash,
      tokenSuffix,
      createdAt: Date.now(),
      expiresAt: null
    });
    return rawToken;
  };

  let requestId = 0;
  const request = async (rawToken: string, method: string, params: Record<string, unknown>) => {
    requestId += 1;
    const response = await POST(
      new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${rawToken}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params })
      })
    );
    expect(response.status).toBe(200);
    return (await response.json()) as ToolBody;
  };

  const rawToken = await createToken(userId);
  const callTool = (name: string, args: Record<string, unknown> = {}, token = rawToken) =>
    request(token, "tools/call", { name, arguments: args });
  const seed = async (overrides: Partial<CalendarEvent> = {}) => {
    const event = buildEvent(accountId, overrides);
    await upsertCalendarEvent(accountId, event);
    return event;
  };

  return { accountId, rawToken, createToken, request, callTool, seed };
}

function errorText(body: ToolBody) {
  expect(body.result?.isError).toBe(true);
  return body.result?.content?.[0]?.text ?? "";
}

describe("/api/mcp calendar tools", () => {
  test("lists the calendar tools with their schemas", async () => {
    const { rawToken, request } = await setup();
    const body = (await request(rawToken, "tools/list", {})) as unknown as {
      result?: {
        tools?: Array<{
          name: string;
          inputSchema?: { properties?: Record<string, unknown>; required?: string[] };
          outputSchema?: { properties?: Record<string, unknown> };
        }>;
      };
    };
    const tools = new Map((body.result?.tools ?? []).map((tool) => [tool.name, tool]));
    for (const name of [
      "list_calendar_events",
      "get_calendar_event",
      "create_calendar_event",
      "update_calendar_event",
      "list_calendar_reminders",
      "set_calendar_reminder",
      "delete_calendar_reminder"
    ]) {
      expect(tools.has(name)).toBe(true);
      expect(tools.get(name)?.outputSchema?.properties).toMatchObject({ ok: expect.any(Object) });
    }
    expect(tools.get("create_calendar_event")?.inputSchema?.required).toEqual(
      expect.arrayContaining(["summary", "start"])
    );
    const descriptions = body.result?.tools as unknown as Array<{ name: string; description?: string }>;
    expect(
      descriptions.find((tool) => tool.name === "update_calendar_event")?.description
    ).toContain("changed as a whole series");
    // Deleting events and answering invitations are deliberately not offered.
    const names = Array.from(tools.keys()).join(" ");
    expect(names).not.toContain("delete_calendar_event");
    expect(names).not.toContain("respond");
  });

  test("lists the occurrences in a range in the account's time zone", async () => {
    const { callTool, seed } = await setup();
    // Daylight saving ended in Berlin on 26 October 2025.
    const series = await seed({
      summary: "Weekly sync",
      startAtMs: Date.UTC(2025, 9, 20, 7, 0, 0),
      endAtMs: Date.UTC(2025, 9, 20, 7, 30, 0),
      startTimezone: "Europe/Berlin",
      endTimezone: "Europe/Berlin",
      recurrenceRule: "FREQ=WEEKLY;COUNT=3"
    });
    const local = await seed({ summary: "Dentist", location: "Main Street 1" });
    const invite = await seed({
      summary: "Project review",
      sourceType: "email",
      startAtMs: Date.UTC(2025, 9, 23, 8, 0, 0),
      endAtMs: Date.UTC(2025, 9, 23, 9, 0, 0),
      organizer: "Ada Example",
      myPartstat: "ACCEPTED",
      messageId: "msg-invite-1"
    });
    const allDay = await seed({
      summary: "Conference",
      allDay: true,
      startAtMs: Date.UTC(2025, 9, 24),
      endAtMs: Date.UTC(2025, 9, 26)
    });
    await seed({
      summary: "Day before the range",
      allDay: true,
      startAtMs: Date.UTC(2025, 9, 19),
      endAtMs: Date.UTC(2025, 9, 20)
    });
    await seed({
      summary: "Day after the range",
      allDay: true,
      startAtMs: Date.UTC(2025, 10, 3),
      endAtMs: Date.UTC(2025, 10, 4)
    });
    await seed({
      summary: "Old event without an end",
      startAtMs: Date.UTC(2020, 0, 5, 9, 0, 0),
      endAtMs: undefined
    });
    const removed = await seed({ summary: "Removed" });
    await softDeleteCalendarEvent(removed.accountId, removed.id);

    const body = await callTool("list_calendar_events", { start: "2025-10-20", end: "2025-11-02" });
    expect(body.result?.isError).toBeUndefined();
    const result = body.result!.structuredContent!;
    expect(result).toMatchObject({
      ok: true,
      timeZone: "Europe/Berlin",
      rangeStart: "2025-10-20T00:00:00+02:00",
      rangeEnd: "2025-11-03T00:00:00+01:00",
      truncated: false
    });
    expect(
      result.events.map((event: any) => [event.summary, event.start, event.end])
    ).toEqual([
      ["Weekly sync", "2025-10-20T09:00:00+02:00", "2025-10-20T09:30:00+02:00"],
      ["Dentist", "2025-10-22T14:00:00+02:00", "2025-10-22T15:00:00+02:00"],
      ["Project review", "2025-10-23T10:00:00+02:00", "2025-10-23T11:00:00+02:00"],
      ["Conference", "2025-10-24", "2025-10-25"],
      ["Weekly sync", "2025-10-27T09:00:00+01:00", "2025-10-27T09:30:00+01:00"]
    ]);

    expect(result.events[0]).toMatchObject({
      eventId: series.id,
      eventUid: series.eventUid,
      recurring: true,
      seriesStart: "2025-10-20T09:00:00+02:00",
      allDay: false,
      editable: true
    });
    // A later occurrence names the same series and where it starts.
    expect(result.events[4]).toMatchObject({
      eventId: series.id,
      start: "2025-10-27T09:00:00+01:00",
      seriesStart: "2025-10-20T09:00:00+02:00"
    });
    expect(result.events[1].seriesStart).toBeUndefined();
    expect(result.events[1]).toMatchObject({
      eventId: local.id,
      location: "Main Street 1",
      recurring: false,
      sourceType: "local",
      editable: true
    });
    expect(result.events[2]).toMatchObject({
      eventId: invite.id,
      sourceType: "email",
      editable: false,
      organizer: "Ada Example",
      myPartstat: "ACCEPTED",
      messageId: "msg-invite-1"
    });
    expect(result.events[3]).toMatchObject({ eventId: allDay.id, allDay: true });

    const text = body.result?.content?.[0]?.text ?? "";
    expect(text).toContain("Returned 5 calendar event occurrence(s)");
    expect(text).toContain(`"Dentist" id=${local.id} location="Main Street 1"`);
    expect(text).toContain(`"Project review" id=${invite.id} read-only`);
  });

  test("filters by text, caps the result and validates the range", async () => {
    const { callTool, seed } = await setup();
    await seed({ summary: "Dentist" });
    await seed({ summary: "Lunch", description: "Bring the DENTIST referral" });
    await seed({ summary: "Standup", startAtMs: Date.UTC(2025, 9, 22, 6, 0, 0), endAtMs: undefined });
    const range = { start: "2025-10-22T00:00:00", end: "2025-10-23T00:00:00" };

    const filtered = await callTool("list_calendar_events", { ...range, query: "dentist" });
    expect(
      filtered.result?.structuredContent?.events.map((event: any) => event.summary).sort()
    ).toEqual(["Dentist", "Lunch"]);

    const capped = await callTool("list_calendar_events", { ...range, limit: 1 });
    expect(capped.result?.structuredContent).toMatchObject({ truncated: true });
    expect(capped.result?.structuredContent?.events.map((event: any) => event.summary)).toEqual([
      "Standup"
    ]);

    // An exclusive date-time end leaves out what starts exactly then.
    const early = await callTool("list_calendar_events", {
      start: "2025-10-22T00:00:00+02:00",
      end: "2025-10-22T14:00:00+02:00"
    });
    expect(early.result?.structuredContent?.events.map((event: any) => event.summary)).toEqual([
      "Standup"
    ]);

    expect(
      errorText(await callTool("list_calendar_events", { start: "2025-10-23", end: "2025-10-22T00:00:00" }))
    ).toContain("end must be after start");
    expect(
      errorText(await callTool("list_calendar_events", { start: "2025-01-01", end: "2028-01-01" }))
    ).toContain("at most 731 days");
    expect(errorText(await callTool("list_calendar_events", { start: "next week" }))).toContain(
      'Invalid start "next week"'
    );
    expect(errorText(await callTool("list_calendar_events", { start: "2025-02-30" }))).toContain(
      'Invalid start "2025-02-30"'
    );
  });

  test("renders in UTC when the account has no calendar time zone", async () => {
    const { callTool, seed } = await setup(null);
    await seed({ summary: "Dentist" });
    const body = await callTool("list_calendar_events", { start: "2025-10-22", end: "2025-10-22" });
    expect(body.result?.structuredContent).toMatchObject({ timeZone: "UTC" });
    expect(body.result?.structuredContent?.events[0].start).toBe("2025-10-22T12:00:00+00:00");
  });

  test("gets one event by id or UID with its details", async () => {
    const { callTool, seed } = await setup();
    const invite = await seed({
      summary: "Project review",
      sourceType: "email",
      description: "Agenda:\n1. Budget",
      attendees: JSON.stringify(["Ada Example <ada@example.test>", "bob@example.test"]),
      startTimezone: "Europe/Budapest",
      startAtMs: Date.UTC(FUTURE_YEAR, 11, 3, 9, 0, 0),
      endAtMs: Date.UTC(FUTURE_YEAR, 11, 3, 10, 0, 0),
      recurrenceRule: "FREQ=DAILY;COUNT=2"
    });

    const byUid = await callTool("get_calendar_event", { eventUid: invite.eventUid });
    expect(byUid.result?.isError).toBeUndefined();
    expect(byUid.result?.structuredContent).toMatchObject({
      ok: true,
      timeZone: "Europe/Berlin",
      event: {
        eventId: invite.id,
        summary: "Project review",
        start: `${FUTURE_YEAR}-12-03T10:00:00+01:00`,
        end: `${FUTURE_YEAR}-12-03T11:00:00+01:00`,
        description: "Agenda:\n1. Budget",
        attendees: ["Ada Example <ada@example.test>", "bob@example.test"],
        eventTimeZone: "Europe/Budapest",
        recurrenceRule: "FREQ=DAILY;COUNT=2",
        recurring: true,
        editable: false,
        nextOccurrence: {
          start: `${FUTURE_YEAR}-12-03T10:00:00+01:00`,
          end: `${FUTURE_YEAR}-12-03T11:00:00+01:00`
        }
      }
    });
    expect(byUid.result?.structuredContent?.event.reminder).toBeUndefined();

    const byId = await callTool("get_calendar_event", { eventId: invite.id });
    expect(byId.result?.structuredContent?.event.eventUid).toBe(invite.eventUid);

    expect(errorText(await callTool("get_calendar_event", {}))).toContain(
      "Provide either eventId or eventUid"
    );
    expect(errorText(await callTool("get_calendar_event", { eventId: "cal-missing" }))).toContain(
      "Calendar event not found"
    );
    await softDeleteCalendarEvent(invite.accountId, invite.id);
    expect(errorText(await callTool("get_calendar_event", { eventId: invite.id }))).toContain(
      "Calendar event not found"
    );
  });

  test("creates a timed event from wall time in the calendar time zone", async () => {
    const { accountId, callTool } = await setup();
    const body = await callTool("create_calendar_event", {
      summary: "  Dentist  ",
      start: "2025-07-10T09:00:00",
      location: "Main Street 1",
      description: "Check-up",
      recurrenceRule: "RRULE:FREQ=YEARLY"
    });
    expect(body.result?.isError).toBeUndefined();
    const created = body.result!.structuredContent!.event;
    expect(created).toMatchObject({
      summary: "Dentist",
      start: "2025-07-10T09:00:00+02:00",
      end: "2025-07-10T10:00:00+02:00",
      allDay: false,
      sourceType: "local",
      editable: true,
      recurring: true,
      recurrenceRule: "FREQ=YEARLY",
      eventTimeZone: "Europe/Berlin"
    });

    const stored = await getCalendarEventById(accountId, created.eventId);
    expect(stored).toMatchObject({
      summary: "Dentist",
      location: "Main Street 1",
      description: "Check-up",
      startAtMs: Date.UTC(2025, 6, 10, 7, 0, 0),
      endAtMs: Date.UTC(2025, 6, 10, 8, 0, 0),
      startTimezone: "Europe/Berlin",
      endTimezone: "Europe/Berlin",
      recurrenceRule: "FREQ=YEARLY",
      sourceType: "local"
    });
    expect(stored?.eventUid).toBe(created.eventUid);
    expect(stored?.messageId).toBeUndefined();
  });

  test("creates events with an explicit zone, an offset, or as all-day", async () => {
    const { accountId, callTool } = await setup();

    const zoned = await callTool("create_calendar_event", {
      summary: "Call New York",
      start: "2025-07-10T09:00:00",
      end: "2025-07-10T09:30",
      timeZone: "America/New_York"
    });
    const zonedEvent = zoned.result!.structuredContent!.event;
    expect(zonedEvent).toMatchObject({
      start: "2025-07-10T15:00:00+02:00",
      end: "2025-07-10T15:30:00+02:00",
      eventTimeZone: "America/New_York"
    });

    const withOffset = await callTool("create_calendar_event", {
      summary: "Webinar",
      start: "2025-07-10T16:00:00Z",
      end: "2025-07-10T18:30:00+01:00"
    });
    const offsetStored = await getCalendarEventById(
      accountId,
      withOffset.result!.structuredContent!.event.eventId
    );
    expect(offsetStored?.startAtMs).toBe(Date.UTC(2025, 6, 10, 16, 0, 0));
    expect(offsetStored?.endAtMs).toBe(Date.UTC(2025, 6, 10, 17, 30, 0));

    const holiday = await callTool("create_calendar_event", {
      summary: "Holiday",
      allDay: true,
      start: "2025-12-24",
      end: "2025-12-26"
    });
    expect(holiday.result!.structuredContent!.event).toMatchObject({
      start: "2025-12-24",
      end: "2025-12-26",
      allDay: true
    });
    const holidayStored = await getCalendarEventById(
      accountId,
      holiday.result!.structuredContent!.event.eventId
    );
    // Stored the iCalendar way: until the midnight after the last day, without a zone.
    expect(holidayStored).toMatchObject({
      startAtMs: Date.UTC(2025, 11, 24),
      endAtMs: Date.UTC(2025, 11, 27),
      allDay: true
    });
    expect(holidayStored?.startTimezone).toBeUndefined();

    const singleDay = await callTool("create_calendar_event", {
      summary: "Birthday",
      allDay: true,
      start: "2025-12-01"
    });
    expect(singleDay.result!.structuredContent!.event).toMatchObject({
      start: "2025-12-01",
      end: "2025-12-01"
    });
  });

  test("rejects events it cannot make sense of", async () => {
    const { callTool } = await setup();
    const create = (args: Record<string, unknown>) =>
      callTool("create_calendar_event", { summary: "Broken", ...args });

    expect(errorText(await create({ start: "tomorrow at nine" }))).toContain('Invalid start');
    expect(errorText(await create({ start: "2025-07-10 09:00" }))).toContain('Invalid start');
    expect(errorText(await create({ start: "2025-07-10T25:00:00" }))).toContain('Invalid start');
    expect(errorText(await create({ start: "2025-07-10T09:00:00", allDay: true }))).toContain(
      "expected a date such as"
    );
    expect(
      errorText(await create({ start: "2025-07-10T09:00:00", end: "2025-07-10T08:00:00" }))
    ).toContain("end must be after start");
    expect(
      errorText(await create({ start: "2025-07-10", end: "2025-07-09", allDay: true }))
    ).toContain("end must not be before start");
    expect(
      errorText(await create({ start: "2025-07-10T09:00:00", timeZone: "Mars/Olympus" }))
    ).toContain('Unknown time zone "Mars/Olympus"');
    expect(
      errorText(await create({ start: "2025-07-10T09:00:00", recurrenceRule: "every monday" }))
    ).toContain("Invalid recurrenceRule");
    expect(errorText(await callTool("create_calendar_event", { start: "2025-07-10T09:00:00" }))).not.toBe(
      ""
    );

    const listed = await callTool("list_calendar_events", { start: "2025-07-01", end: "2025-07-31" });
    expect(listed.result?.structuredContent?.events).toEqual([]);
  });

  test("updates an event created here and keeps its duration when it moves", async () => {
    const { accountId, callTool } = await setup();
    const created = await callTool("create_calendar_event", {
      summary: "Dentist",
      start: `${FUTURE_YEAR}-12-03T09:00:00`,
      end: `${FUTURE_YEAR}-12-03T09:45:00`,
      location: "Main Street 1",
      description: "Check-up"
    });
    const eventId = created.result!.structuredContent!.event.eventId;
    await callTool("set_calendar_reminder", { eventId, leadMinutes: 30 });

    const moved = await callTool("update_calendar_event", {
      eventId,
      start: `${FUTURE_YEAR}-12-04T14:00:00`,
      summary: "Dentist (moved)",
      location: ""
    });
    expect(moved.result?.isError).toBeUndefined();
    expect(moved.result!.structuredContent!.event).toMatchObject({
      eventId,
      summary: "Dentist (moved)",
      start: `${FUTURE_YEAR}-12-04T14:00:00+01:00`,
      end: `${FUTURE_YEAR}-12-04T14:45:00+01:00`,
      description: "Check-up",
      // The reminder scheduled on the event moves with it.
      reminder: {
        eventStart: `${FUTURE_YEAR}-12-04T14:00:00+01:00`,
        triggerAt: `${FUTURE_YEAR}-12-04T13:30:00+01:00`,
        eventTitle: "Dentist (moved)"
      }
    });
    expect(moved.result!.structuredContent!.event.location).toBeUndefined();

    const stored = await getCalendarEventById(accountId, eventId);
    expect(stored?.startAtMs).toBe(Date.UTC(FUTURE_YEAR, 11, 4, 13, 0, 0));
    expect(stored?.location).toBeUndefined();
    expect(stored?.createdAtMs).toBeLessThanOrEqual(stored!.updatedAtMs);

    const allDay = await callTool("update_calendar_event", {
      eventId,
      allDay: true,
      start: `${FUTURE_YEAR}-12-05`
    });
    expect(allDay.result!.structuredContent!.event).toMatchObject({
      start: `${FUTURE_YEAR}-12-05`,
      end: `${FUTURE_YEAR}-12-05`,
      allDay: true
    });
    expect((await getCalendarEventById(accountId, eventId))?.startTimezone).toBeUndefined();

    const extended = await callTool("update_calendar_event", { eventId, end: `${FUTURE_YEAR}-12-07` });
    expect(extended.result!.structuredContent!.event).toMatchObject({
      start: `${FUTURE_YEAR}-12-05`,
      end: `${FUTURE_YEAR}-12-07`
    });
    const shifted = await callTool("update_calendar_event", { eventId, start: `${FUTURE_YEAR}-12-10` });
    expect(shifted.result!.structuredContent!.event).toMatchObject({
      start: `${FUTURE_YEAR}-12-10`,
      end: `${FUTURE_YEAR}-12-12`
    });

    const timedAgain = await callTool("update_calendar_event", {
      eventId,
      allDay: false,
      start: `${FUTURE_YEAR}-12-10T08:00:00`
    });
    expect(timedAgain.result!.structuredContent!.event).toMatchObject({
      start: `${FUTURE_YEAR}-12-10T08:00:00+01:00`,
      end: `${FUTURE_YEAR}-12-10T09:00:00+01:00`,
      eventTimeZone: "Europe/Berlin"
    });

    expect(errorText(await callTool("update_calendar_event", { eventId }))).toContain(
      "Nothing to update"
    );
    expect(errorText(await callTool("update_calendar_event", { eventId, allDay: true }))).toContain(
      "Provide start when changing allDay"
    );
    expect(
      errorText(
        await callTool("update_calendar_event", { eventId, end: `${FUTURE_YEAR}-12-10T07:00:00` })
      )
    ).toContain("end must be after start");
  });

  test("moves a recurring event as a whole series", async () => {
    const { callTool, seed } = await setup();
    const series = await seed({
      summary: "Weekly sync",
      startAtMs: Date.UTC(2025, 9, 20, 7, 0, 0),
      endAtMs: Date.UTC(2025, 9, 20, 7, 30, 0),
      startTimezone: "Europe/Berlin",
      endTimezone: "Europe/Berlin",
      recurrenceRule: "FREQ=WEEKLY;COUNT=3"
    });

    const moved = await callTool("update_calendar_event", {
      eventId: series.id,
      start: "2025-10-21T10:00:00"
    });
    expect(moved.result!.structuredContent!.event).toMatchObject({
      start: "2025-10-21T10:00:00+02:00",
      seriesStart: "2025-10-21T10:00:00+02:00",
      recurrenceRule: "FREQ=WEEKLY;COUNT=3"
    });

    const listed = await callTool("list_calendar_events", { start: "2025-10-20", end: "2025-11-09" });
    expect(listed.result!.structuredContent!.events.map((event: any) => event.start)).toEqual([
      "2025-10-21T10:00:00+02:00",
      "2025-10-28T10:00:00+01:00",
      "2025-11-04T10:00:00+01:00"
    ]);
  });

  test("edits an event whose stored time zone it cannot resolve", async () => {
    const { accountId, callTool, seed } = await setup();
    const event = await seed({ startTimezone: "Customized Time Zone" });

    const renamed = await callTool("update_calendar_event", { eventId: event.id, summary: "Renamed" });
    expect(renamed.result?.isError).toBeUndefined();
    expect(await getCalendarEventById(accountId, event.id)).toMatchObject({
      summary: "Renamed",
      startAtMs: event.startAtMs,
      startTimezone: "Customized Time Zone"
    });

    expect(
      errorText(
        await callTool("update_calendar_event", { eventId: event.id, timeZone: "Mars/Olympus" })
      )
    ).toContain('Unknown time zone "Mars/Olympus"');
  });

  test("refuses to edit an event that came from an invitation or a CalDAV server", async () => {
    const { accountId, callTool, seed } = await setup();
    for (const sourceType of ["email", "sent-invite", "caldav"] as const) {
      const event = await seed({ summary: "Not ours", sourceType });
      const body = await callTool("update_calendar_event", { eventId: event.id, summary: "Hijacked" });
      expect(errorText(body)).toContain("cannot be edited over MCP");
      expect(await getCalendarEventById(accountId, event.id)).toMatchObject({
        summary: "Not ours",
        updatedAtMs: event.updatedAtMs
      });
    }
  });

  test("schedules, replaces, lists and deletes a reminder", async () => {
    const { accountId, callTool, createToken, seed } = await setup();
    // A reminder is personal, so it is allowed on a read-only invitation too.
    const invite = await seed({
      summary: "Project review",
      sourceType: "email",
      location: "Room 4",
      messageId: "msg-invite-1",
      startAtMs: Date.UTC(FUTURE_YEAR, 11, 3, 9, 0, 0),
      endAtMs: Date.UTC(FUTURE_YEAR, 11, 3, 10, 0, 0)
    });

    const scheduled = await callTool("set_calendar_reminder", { eventId: invite.id, leadMinutes: 15 });
    expect(scheduled.result?.isError).toBeUndefined();
    expect(scheduled.result?.structuredContent).toMatchObject({
      ok: true,
      replaced: false,
      reminder: {
        eventUid: invite.eventUid,
        eventTitle: "Project review",
        eventStart: `${FUTURE_YEAR}-12-03T10:00:00+01:00`,
        triggerAt: `${FUTURE_YEAR}-12-03T09:45:00+01:00`,
        leadMinutes: 15,
        leadLabel: "15 minutes before",
        messageId: "msg-invite-1"
      }
    });
    const reminderId = scheduled.result!.structuredContent!.reminder.reminderId;

    const replaced = await callTool("set_calendar_reminder", {
      eventUid: invite.eventUid,
      leadMinutes: 1440
    });
    expect(replaced.result?.structuredContent).toMatchObject({
      replaced: true,
      reminder: { reminderId, leadMinutes: 1440, leadLabel: "Day before" }
    });
    expect(await listCalendarReminders(accountId, USER_ID)).toHaveLength(1);

    const listed = await callTool("list_calendar_reminders");
    expect(listed.result?.structuredContent?.reminders).toEqual([
      expect.objectContaining({ reminderId, leadMinutes: 1440, eventTitle: "Project review" })
    ]);

    const events = await callTool("list_calendar_events", {
      start: `${FUTURE_YEAR}-12-03`,
      end: `${FUTURE_YEAR}-12-03`
    });
    expect(events.result?.structuredContent?.events[0]).toMatchObject({
      eventId: invite.id,
      reminderLeadMinutes: 1440
    });
    const detail = await callTool("get_calendar_event", { eventId: invite.id });
    expect(detail.result?.structuredContent?.event.reminder).toMatchObject({ reminderId });

    // Another user of the same account neither sees nor can delete it.
    const otherUserToken = await createToken("user-mcp-calendar-other");
    const otherList = await callTool("list_calendar_reminders", {}, otherUserToken);
    expect(otherList.result?.structuredContent?.reminders).toEqual([]);
    expect(
      errorText(await callTool("delete_calendar_reminder", { reminderId }, otherUserToken))
    ).toContain("Calendar reminder not found");

    const deleted = await callTool("delete_calendar_reminder", { reminderId });
    expect(deleted.result?.structuredContent).toEqual({ ok: true, reminderId });
    expect(await listCalendarReminders(accountId, USER_ID)).toEqual([]);
    expect(errorText(await callTool("delete_calendar_reminder", { reminderId }))).toContain(
      "Calendar reminder not found"
    );
    // The event is untouched by all of this.
    expect(await getCalendarEventById(accountId, invite.id)).toMatchObject({
      summary: "Project review",
      updatedAtMs: invite.updatedAtMs
    });
  });

  test("only schedules reminders it can deliver", async () => {
    const { accountId, callTool, seed } = await setup();
    const upcoming = await seed({
      startAtMs: Date.UTC(FUTURE_YEAR, 11, 3, 9, 0, 0),
      endAtMs: Date.UTC(FUTURE_YEAR, 11, 3, 10, 0, 0)
    });
    const past = await seed({ summary: "Long over" });

    expect(
      errorText(await callTool("set_calendar_reminder", { eventId: upcoming.id, leadMinutes: 17 }))
    ).toContain("leadMinutes must be one of: 0, 5, 10, 15, 20, 30, 45, 60, 120, 1440");
    expect(
      errorText(await callTool("set_calendar_reminder", { eventId: past.id, leadMinutes: 15 }))
    ).toContain("The event is over");
    expect(errorText(await callTool("set_calendar_reminder", { leadMinutes: 15 }))).toContain(
      "Provide either eventId or eventUid"
    );
    expect(await listCalendarReminders(accountId, USER_ID)).toEqual([]);
  });

  test("keeps another account's calendar out of reach", async () => {
    const mine = await setup();
    const theirs = await setup();
    const foreign = await theirs.seed({ summary: "Their event" });

    expect(
      errorText(await mine.callTool("get_calendar_event", { eventId: foreign.id }))
    ).toContain("Calendar event not found");
    expect(
      errorText(
        await mine.callTool("list_calendar_events", {
          accountId: theirs.accountId,
          start: "2025-10-22",
          end: "2025-10-22"
        })
      )
    ).toContain("not found or not accessible");
    expect(
      errorText(
        await mine.callTool("update_calendar_event", { eventId: foreign.id, summary: "Hijacked" })
      )
    ).toContain("Calendar event not found");
    expect(await getCalendarEventById(theirs.accountId, foreign.id)).toMatchObject({
      summary: "Their event"
    });
  });
});
