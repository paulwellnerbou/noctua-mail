import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { RRule } from "rrule";
import { z } from "zod";
import { resolveAccountCalendarTimeZone } from "@/lib/accountSettings";
import { saveCalendarEventUpdate } from "@/lib/calendarEventMutations";
import { generateCalendarEventId } from "@/lib/calendarEventUids";
import { expandCalendarEventForRange } from "@/lib/calendarOccurrences";
import { CALENDAR_REMINDER_LEAD_OPTIONS } from "@/lib/calendarReminderLeads";
import {
  fromCalendarTimeZoneWallDate,
  isValidCalendarTimeZone,
  resolveCalendarTimeZoneId,
  toCalendarTimeZoneWallDate
} from "@/lib/calendarTimezones";
import type { Account, CalendarEvent, CalendarReminder } from "@/lib/data";
import { ACCOUNT_ID_ARG, buildToolResult } from "@/lib/mcpToolHelpers";
import { getEventOccurrenceInfo } from "@/lib/reminderRecurrence";
import {
  deleteCalendarReminderById,
  getCalendarEventById,
  getCalendarEventByUid,
  listCalendarEvents,
  listCalendarReminders,
  upsertCalendarEvent,
  upsertCalendarReminder
} from "@/lib/serverDb";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RANGE_DAYS = 30;
const MAX_RANGE_DAYS = 731;
const DEFAULT_EVENT_LIMIT = 200;
const MAX_EVENT_LIMIT = 500;
const DEFAULT_EVENT_DURATION_MS = 60 * 60 * 1000;

export type McpCalendarContext = {
  accountId: string;
  account: Account;
  /** Reminders belong to a user, not to the account. */
  userId: string;
};

type ResolveCalendarContext = (requestedAccountId?: string) => Promise<McpCalendarContext>;

const DATE_TIME_FORMAT_NOTE =
  "ISO 8601 date-time such as 2026-12-24T18:30:00. Without a UTC offset it is wall time in the calendar time zone (see timeZone).";
const ALL_DAY_NOTE =
  "For an all-day event use plain dates (2026-12-24); end is then the last day, inclusive.";

const LIST_CALENDAR_EVENTS_SCHEMA = {
  ...ACCOUNT_ID_ARG,
  start: z.string().trim().optional().describe(
    `Start of the range, inclusive: a date (2026-12-24) or an ${DATE_TIME_FORMAT_NOTE} Defaults to now.`
  ),
  end: z.string().trim().optional().describe(
    `End of the range: a date, which includes that whole day, or a date-time, which is exclusive. Defaults to ${DEFAULT_RANGE_DAYS} days after start. The range may span at most ${MAX_RANGE_DAYS} days.`
  ),
  query: z.string().trim().optional().describe(
    "Only events whose title, location or description contains this text, ignoring case."
  ),
  limit: z.number().int().min(1).max(MAX_EVENT_LIMIT).optional().describe(
    `Maximum number of occurrences to return. Default ${DEFAULT_EVENT_LIMIT}, max ${MAX_EVENT_LIMIT}.`
  )
};

const EVENT_REFERENCE_SCHEMA = {
  ...ACCOUNT_ID_ARG,
  eventId: z.string().trim().optional().describe("Event id as returned by list_calendar_events."),
  eventUid: z.string().trim().optional().describe(
    "iCalendar UID of the event; an alternative to eventId."
  )
};

const EVENT_FIELDS_SCHEMA = {
  description: z.string().optional(),
  location: z.string().optional(),
  allDay: z.boolean().optional().describe(ALL_DAY_NOTE),
  timeZone: z.string().trim().optional().describe(
    "IANA time zone such as Europe/Berlin that start and end are given in, and that a recurring event follows. Defaults to the account's calendar time zone."
  ),
  recurrenceRule: z.string().optional().describe(
    "iCalendar RRULE without the RRULE: prefix, such as FREQ=WEEKLY;BYDAY=MO."
  )
};

const CREATE_CALENDAR_EVENT_SCHEMA = {
  ...ACCOUNT_ID_ARG,
  summary: z.string().trim().min(1).describe("Title of the event."),
  start: z.string().trim().min(1).describe(`${DATE_TIME_FORMAT_NOTE} ${ALL_DAY_NOTE}`),
  end: z.string().trim().optional().describe(
    "Defaults to one hour after start, or to a single day for an all-day event."
  ),
  ...EVENT_FIELDS_SCHEMA
};

const UPDATE_CALENDAR_EVENT_SCHEMA = {
  ...ACCOUNT_ID_ARG,
  eventId: z.string().trim().min(1).describe("Event id as returned by list_calendar_events."),
  summary: z.string().trim().min(1).optional(),
  start: z.string().trim().min(1).optional().describe(
    `${DATE_TIME_FORMAT_NOTE} ${ALL_DAY_NOTE} Moving start without giving end keeps the duration.`
  ),
  end: z.string().trim().min(1).optional(),
  ...EVENT_FIELDS_SCHEMA
};

const REMINDER_LEAD_MINUTES = CALENDAR_REMINDER_LEAD_OPTIONS.map((option) => option.minutes);

const SET_CALENDAR_REMINDER_SCHEMA = {
  ...EVENT_REFERENCE_SCHEMA,
  leadMinutes: z.number().int().describe(
    `Minutes before the event starts at which to notify. One of: ${REMINDER_LEAD_MINUTES.join(", ")}.`
  )
};

const DELETE_CALENDAR_REMINDER_SCHEMA = {
  ...ACCOUNT_ID_ARG,
  reminderId: z.string().trim().min(1).describe("Reminder id as returned by list_calendar_reminders.")
};

const CALENDAR_REMINDER_SCHEMA = {
  reminderId: z.string(),
  eventUid: z.string().optional(),
  eventTitle: z.string(),
  eventStart: z.string().describe("Start of the occurrence the reminder fires for next."),
  leadMinutes: z.number(),
  leadLabel: z.string(),
  triggerAt: z.string(),
  messageId: z.string().optional()
};

const CALENDAR_EVENT_SCHEMA = {
  eventId: z.string(),
  eventUid: z.string(),
  summary: z.string(),
  start: z.string(),
  end: z.string().optional(),
  allDay: z.boolean(),
  location: z.string().optional(),
  status: z.string().optional(),
  recurring: z.boolean(),
  seriesStart: z.string().optional().describe(
    "Start of the first occurrence of the recurring series this entry belongs to. update_calendar_event moves the series from there."
  ),
  sourceType: z.enum(["local", "caldav", "email", "sent-invite"]),
  editable: z.boolean().describe("Whether update_calendar_event accepts this event."),
  myPartstat: z.string().optional(),
  organizer: z.string().optional(),
  messageId: z.string().optional().describe("Message the event was created from, if any."),
  reminderLeadMinutes: z.number().optional().describe(
    "Lead time of the reminder scheduled on this event, if there is one."
  )
};

const CALENDAR_EVENT_DETAIL_SCHEMA = {
  ...CALENDAR_EVENT_SCHEMA,
  description: z.string().optional(),
  attendees: z.array(z.string()).optional(),
  eventTimeZone: z.string().optional().describe("Time zone the event itself is defined in."),
  recurrenceRule: z.string().optional(),
  nextOccurrence: z
    .object({ start: z.string(), end: z.string().optional() })
    .optional()
    .describe("Current or next occurrence of a recurring event; start and end describe its first one."),
  createdAt: z.string(),
  updatedAt: z.string(),
  reminder: z.object(CALENDAR_REMINDER_SCHEMA).optional()
};

const TIME_ZONE_OUTPUT = z.string().describe("Time zone that date-times in this result are rendered in.");

const LIST_CALENDAR_EVENTS_OUTPUT_SCHEMA = {
  ok: z.boolean(),
  timeZone: TIME_ZONE_OUTPUT,
  rangeStart: z.string(),
  rangeEnd: z.string(),
  events: z.array(z.object(CALENDAR_EVENT_SCHEMA)),
  truncated: z.boolean().describe("True when more occurrences matched than limit allowed.")
};

const CALENDAR_EVENT_OUTPUT_SCHEMA = {
  ok: z.boolean(),
  timeZone: TIME_ZONE_OUTPUT,
  event: z.object(CALENDAR_EVENT_DETAIL_SCHEMA)
};

const LIST_CALENDAR_REMINDERS_OUTPUT_SCHEMA = {
  ok: z.boolean(),
  timeZone: TIME_ZONE_OUTPUT,
  reminders: z.array(z.object(CALENDAR_REMINDER_SCHEMA))
};

const SET_CALENDAR_REMINDER_OUTPUT_SCHEMA = {
  ok: z.boolean(),
  timeZone: TIME_ZONE_OUTPUT,
  replaced: z.boolean(),
  reminder: z.object(CALENDAR_REMINDER_SCHEMA)
};

const DELETE_CALENDAR_REMINDER_OUTPUT_SCHEMA = {
  ok: z.boolean(),
  reminderId: z.string()
};

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/i;

const pad2 = (value: number) => String(value).padStart(2, "0");

function resolveTimeZone(account: Account, requested?: string) {
  if (requested?.trim()) {
    const zone = resolveCalendarTimeZoneId(requested);
    if (!zone || !isValidCalendarTimeZone(zone)) {
      throw new Error(`Unknown time zone "${requested}". Use an IANA name such as Europe/Berlin.`);
    }
    return zone;
  }
  return resolveAccountCalendarTimeZone(account.settings) ?? "UTC";
}

/** UTC midnight of a calendar date, which is how all-day events are stored. */
function parseDate(value: string, field: string) {
  const trimmed = value.trim();
  const match = trimmed.match(DATE_PATTERN);
  const ms = match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : Number.NaN;
  // Date.UTC rolls an impossible date over to the next month instead of rejecting it.
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== trimmed) {
    throw new Error(`Invalid ${field} "${value}": expected a date such as 2026-12-24.`);
  }
  return ms;
}

function parseDateTime(value: string, zone: string, field: string) {
  const trimmed = value.trim();
  const match = trimmed.match(DATE_TIME_PATTERN);
  const invalid = () =>
    new Error(
      `Invalid ${field} "${value}": expected an ISO 8601 date-time such as 2026-12-24T18:30:00, optionally with a UTC offset.`
    );
  if (!match) throw invalid();
  const [, year, month, day, hour, minute, second, offset] = match;
  if (offset) {
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms)) throw invalid();
    return ms;
  }
  const wallMs = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second ?? 0)
  );
  if (
    !Number.isFinite(wallMs) ||
    new Date(wallMs).toISOString().slice(0, 16) !== `${year}-${month}-${day}T${hour}:${minute}`
  ) {
    throw invalid();
  }
  return fromCalendarTimeZoneWallDate(new Date(wallMs), zone).getTime();
}

function parseRangeBoundary(value: string, zone: string, field: "start" | "end") {
  if (!DATE_PATTERN.test(value.trim())) return parseDateTime(value, zone, field);
  const dayMs = parseDate(value, field) + (field === "end" ? DAY_MS : 0);
  return fromCalendarTimeZoneWallDate(new Date(dayMs), zone).getTime();
}

function formatDateTime(ms: number, zone: string) {
  const wall = toCalendarTimeZoneWallDate(new Date(ms), zone);
  const offsetMinutes = Math.round((wall.getTime() - ms) / 60000);
  const absolute = Math.abs(offsetMinutes);
  const offset = `${offsetMinutes < 0 ? "-" : "+"}${pad2(Math.floor(absolute / 60))}:${pad2(absolute % 60)}`;
  return `${wall.toISOString().slice(0, 19)}${offset}`;
}

function formatDate(ms: number) {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * All-day events are stored the iCalendar way, ending at the midnight after
 * their last day; callers get that last day instead, which is what people mean
 * by "until the 26th". A stored end on the start day is a single-day event.
 */
function lastDayOf(startAtMs: number, endAtMs: number | undefined) {
  return endAtMs == null ? startAtMs : Math.max(startAtMs, endAtMs - DAY_MS);
}

function formatEventTimes(allDay: boolean, startAtMs: number, endAtMs: number | undefined, zone: string) {
  if (allDay) {
    return { start: formatDate(startAtMs), end: formatDate(lastDayOf(startAtMs, endAtMs)) };
  }
  return {
    start: formatDateTime(startAtMs, zone),
    end: endAtMs == null ? undefined : formatDateTime(endAtMs, zone)
  };
}

// Events that arrived as invites, or come from a CalDAV server, are owned by
// their organizer or that server; only events created here can be rewritten.
function isEditable(event: CalendarEvent) {
  return event.sourceType === "local";
}

function toMcpEvent(
  event: CalendarEvent,
  startAtMs: number,
  endAtMs: number | undefined,
  zone: string,
  reminderLeadMinutes?: number
) {
  const recurring = Boolean(event.recurrenceRule?.trim());
  return {
    eventId: event.id,
    eventUid: event.eventUid,
    summary: event.summary,
    ...formatEventTimes(event.allDay, startAtMs, endAtMs, zone),
    allDay: event.allDay,
    location: event.location,
    status: event.status,
    recurring,
    // Every occurrence carries the id of its series, so a client needs this
    // to see that an entry's own start is not what an update would change.
    seriesStart: recurring
      ? formatEventTimes(event.allDay, event.startAtMs, event.endAtMs, zone).start
      : undefined,
    sourceType: event.sourceType,
    editable: isEditable(event),
    myPartstat: event.myPartstat,
    organizer: event.organizer,
    messageId: event.messageId,
    reminderLeadMinutes
  };
}

function toMcpReminder(reminder: CalendarReminder, zone: string) {
  return {
    reminderId: reminder.id,
    eventUid: reminder.eventUid,
    eventTitle: reminder.eventTitle,
    eventStart: formatDateTime(reminder.nextEventStartAtMs, zone),
    leadMinutes: reminder.leadMinutes,
    leadLabel: reminder.leadLabel,
    triggerAt: formatDateTime(reminder.triggerAtMs, zone),
    messageId: reminder.messageId
  };
}

function reminderKey(eventUid?: string) {
  return eventUid?.trim().toLowerCase() ?? "";
}

function parseAttendees(value?: string) {
  if (!value?.trim()) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.map(String);
  } catch {
    // not JSON: a single label
  }
  return [value];
}

function normalizeRecurrenceRule(value: string) {
  const rule = value.trim().replace(/^RRULE:/i, "").trim();
  if (!rule) return undefined;
  try {
    if (RRule.fromString(rule).origOptions.freq === undefined) throw new Error("missing FREQ");
  } catch {
    throw new Error(
      `Invalid recurrenceRule "${value}": expected an iCalendar RRULE such as FREQ=WEEKLY;BYDAY=MO.`
    );
  }
  return rule;
}

async function requireEvent(accountId: string, reference: { eventId?: string; eventUid?: string }) {
  const eventId = reference.eventId?.trim() ?? "";
  const eventUid = reference.eventUid?.trim() ?? "";
  if (!eventId && !eventUid) {
    throw new Error("Provide either eventId or eventUid.");
  }
  const event = eventId
    ? await getCalendarEventById(accountId, eventId)
    : await getCalendarEventByUid(accountId, eventUid);
  if (!event || event.deletedAtMs) {
    throw new Error("Calendar event not found");
  }
  return event;
}

function formatEventLine(event: ReturnType<typeof toMcpEvent>) {
  const when = event.end && event.end !== event.start ? `${event.start} to ${event.end}` : event.start;
  const parts = [`- ${when}`, JSON.stringify(event.summary), `id=${event.eventId}`];
  if (event.location) parts.push(`location=${JSON.stringify(event.location)}`);
  if (!event.editable) parts.push("read-only");
  return parts.join(" ");
}

async function listEvents(
  context: McpCalendarContext,
  args: { start?: string; end?: string; query?: string; limit?: number }
) {
  const zone = resolveTimeZone(context.account);
  const rangeStartMs = args.start ? parseRangeBoundary(args.start, zone, "start") : Date.now();
  const rangeEndMs = args.end
    ? parseRangeBoundary(args.end, zone, "end")
    : rangeStartMs + DEFAULT_RANGE_DAYS * DAY_MS;
  if (rangeEndMs <= rangeStartMs) {
    throw new Error("end must be after start.");
  }
  if (rangeEndMs - rangeStartMs > MAX_RANGE_DAYS * DAY_MS) {
    throw new Error(`The range may span at most ${MAX_RANGE_DAYS} days.`);
  }

  // An all-day event has no zone: it covers the calendar date wherever the
  // reader is, so it is matched against the range's wall-clock dates.
  const wallRange = {
    startMs: toCalendarTimeZoneWallDate(new Date(rangeStartMs), zone).getTime(),
    endMs: toCalendarTimeZoneWallDate(new Date(rangeEndMs), zone).getTime()
  };
  const instantRange = { startMs: rangeStartMs, endMs: rangeEndMs };

  // A day of slack on both sides, because that wall-clock range can reach up
  // to a zone offset beyond the instants the query is given.
  const [events, reminders] = await Promise.all([
    listCalendarEvents(context.accountId, rangeStartMs - DAY_MS, rangeEndMs + DAY_MS),
    listCalendarReminders(context.accountId, context.userId)
  ]);
  const leadMinutesByEventUid = new Map(
    reminders.map((reminder) => [reminderKey(reminder.eventUid), reminder.leadMinutes] as const)
  );
  const needle = args.query?.trim().toLowerCase() ?? "";

  const occurrences = events
    .filter(
      (event) =>
        !needle ||
        [event.summary, event.location, event.description].some((text) =>
          text?.toLowerCase().includes(needle)
        )
    )
    .flatMap((event) => {
      const range = event.allDay ? wallRange : instantRange;
      return expandCalendarEventForRange(event, range.startMs, range.endMs).filter((occurrence) => {
        const startMs = occurrence.displayStartAtMs;
        // An all-day event lasts its whole day even when stored without an end.
        const endMs = Math.max(occurrence.displayEndAtMs ?? startMs, event.allDay ? startMs + DAY_MS : startMs);
        return startMs < range.endMs && (startMs >= range.startMs || endMs > range.startMs);
      });
    })
    .sort((left, right) => left.displayStartAtMs - right.displayStartAtMs);

  const limit = args.limit ?? DEFAULT_EVENT_LIMIT;
  const items = occurrences
    .slice(0, limit)
    .map((occurrence) =>
      toMcpEvent(
        occurrence.event,
        occurrence.displayStartAtMs,
        occurrence.displayEndAtMs,
        zone,
        leadMinutesByEventUid.get(reminderKey(occurrence.event.eventUid))
      )
    );

  return {
    ok: true,
    timeZone: zone,
    rangeStart: formatDateTime(rangeStartMs, zone),
    rangeEnd: formatDateTime(rangeEndMs, zone),
    events: items,
    truncated: occurrences.length > items.length
  };
}

async function describeEvent(context: McpCalendarContext, event: CalendarEvent) {
  const zone = resolveTimeZone(context.account);
  const reminders = await listCalendarReminders(context.accountId, context.userId);
  const reminder = reminders.find(
    (item) => item.eventUid && reminderKey(item.eventUid) === reminderKey(event.eventUid)
  );
  const recurring = Boolean(event.recurrenceRule?.trim());
  const next = recurring
    ? getEventOccurrenceInfo({
        eventStartAtMs: event.startAtMs,
        eventEndAtMs: event.endAtMs,
        recurrenceRule: event.recurrenceRule,
        recurrenceDates: event.recurrenceDates,
        excludedDates: event.excludedDates,
        startTimezone: event.startTimezone
      })
    : null;

  return {
    ok: true,
    timeZone: zone,
    event: {
      ...toMcpEvent(event, event.startAtMs, event.endAtMs, zone, reminder?.leadMinutes),
      description: event.description,
      attendees: parseAttendees(event.attendees),
      eventTimeZone: event.startTimezone,
      recurrenceRule: event.recurrenceRule,
      nextOccurrence: next?.isFuture
        ? formatEventTimes(event.allDay, next.startAtMs, next.endAtMs, zone)
        : undefined,
      createdAt: formatDateTime(event.createdAtMs, zone),
      updatedAt: formatDateTime(event.updatedAtMs, zone),
      reminder: reminder ? toMcpReminder(reminder, zone) : undefined
    }
  };
}

type EventFieldArgs = {
  description?: string;
  location?: string;
  allDay?: boolean;
  timeZone?: string;
  recurrenceRule?: string;
};

async function createEvent(
  context: McpCalendarContext,
  args: EventFieldArgs & { summary: string; start: string; end?: string }
) {
  const allDay = args.allDay ?? false;
  const zone = resolveTimeZone(context.account, args.timeZone);
  let startAtMs: number;
  let endAtMs: number;
  if (allDay) {
    startAtMs = parseDate(args.start, "start");
    const lastDayMs = args.end ? parseDate(args.end, "end") : startAtMs;
    if (lastDayMs < startAtMs) throw new Error("end must not be before start.");
    endAtMs = lastDayMs + DAY_MS;
  } else {
    startAtMs = parseDateTime(args.start, zone, "start");
    endAtMs = args.end ? parseDateTime(args.end, zone, "end") : startAtMs + DEFAULT_EVENT_DURATION_MS;
    if (endAtMs <= startAtMs) throw new Error("end must be after start.");
  }

  const now = Date.now();
  const event: CalendarEvent = {
    id: generateCalendarEventId(),
    accountId: context.accountId,
    eventUid: generateCalendarEventId(),
    summary: args.summary.trim(),
    description: args.description?.trim() || undefined,
    location: args.location?.trim() || undefined,
    startAtMs,
    endAtMs,
    allDay,
    // Stored with its zone so that a recurring event keeps its wall-clock time across daylight saving.
    startTimezone: allDay ? undefined : zone,
    endTimezone: allDay ? undefined : zone,
    recurrenceRule: args.recurrenceRule ? normalizeRecurrenceRule(args.recurrenceRule) : undefined,
    sourceType: "local",
    createdAtMs: now,
    updatedAtMs: now
  };
  await upsertCalendarEvent(context.accountId, event);
  return describeEvent(context, event);
}

async function updateEvent(
  context: McpCalendarContext,
  args: EventFieldArgs & { eventId: string; summary?: string; start?: string; end?: string }
) {
  const existing = await requireEvent(context.accountId, { eventId: args.eventId });
  if (!isEditable(existing)) {
    throw new Error(
      `Event ${existing.id} was not created in Noctua (source: ${existing.sourceType}) and cannot be edited over MCP.`
    );
  }
  const changes = [
    args.summary,
    args.start,
    args.end,
    args.description,
    args.location,
    args.allDay,
    args.timeZone,
    args.recurrenceRule
  ];
  if (changes.every((value) => value === undefined)) {
    throw new Error("Nothing to update: provide at least one field to change.");
  }

  const allDay = args.allDay ?? existing.allDay;
  if (allDay !== existing.allDay && args.start === undefined) {
    throw new Error("Provide start when changing allDay.");
  }
  // Only a zone the caller names is rejected when unknown; a stored one that
  // does not resolve must not make the event uneditable.
  const storedZone = resolveCalendarTimeZoneId(existing.startTimezone);
  const zone = resolveTimeZone(
    context.account,
    args.timeZone?.trim() || (storedZone && isValidCalendarTimeZone(storedZone) ? storedZone : undefined)
  );

  let startAtMs = existing.startAtMs;
  let endAtMs = existing.endAtMs;
  if (args.start !== undefined || args.end !== undefined) {
    // The shape the event keeps when only its start moves; none when it switches between all-day and timed.
    const sameKind = allDay === existing.allDay;
    if (allDay) {
      startAtMs = args.start !== undefined ? parseDate(args.start, "start") : existing.startAtMs;
      const keptDays = sameKind ? lastDayOf(existing.startAtMs, existing.endAtMs) - existing.startAtMs : 0;
      const lastDayMs = args.end !== undefined ? parseDate(args.end, "end") : startAtMs + keptDays;
      if (lastDayMs < startAtMs) throw new Error("end must not be before start.");
      endAtMs = lastDayMs + DAY_MS;
    } else {
      startAtMs =
        args.start !== undefined ? parseDateTime(args.start, zone, "start") : existing.startAtMs;
      if (args.end !== undefined) {
        endAtMs = parseDateTime(args.end, zone, "end");
      } else if (!sameKind) {
        endAtMs = startAtMs + DEFAULT_EVENT_DURATION_MS;
      } else if (existing.endAtMs != null) {
        endAtMs = startAtMs + (existing.endAtMs - existing.startAtMs);
      }
      if (endAtMs != null && endAtMs <= startAtMs) throw new Error("end must be after start.");
    }
  }

  // An all-day event has no zone; one that becomes timed gets one, as a new event would.
  const zoneOfUpdated = (current?: string) => {
    if (allDay) return undefined;
    if (args.timeZone?.trim() || existing.allDay) return zone;
    return current;
  };

  const updated: CalendarEvent = {
    ...existing,
    summary: args.summary?.trim() || existing.summary,
    description:
      args.description !== undefined ? args.description.trim() || undefined : existing.description,
    location: args.location !== undefined ? args.location.trim() || undefined : existing.location,
    startAtMs,
    endAtMs,
    allDay,
    startTimezone: zoneOfUpdated(existing.startTimezone),
    endTimezone: zoneOfUpdated(existing.endTimezone),
    recurrenceRule:
      args.recurrenceRule !== undefined
        ? normalizeRecurrenceRule(args.recurrenceRule)
        : existing.recurrenceRule,
    updatedAtMs: Date.now(),
    deletedAtMs: undefined
  };
  await saveCalendarEventUpdate(context.accountId, updated);
  return describeEvent(context, updated);
}

async function setReminder(
  context: McpCalendarContext,
  args: { eventId?: string; eventUid?: string; leadMinutes: number }
) {
  const option = CALENDAR_REMINDER_LEAD_OPTIONS.find((item) => item.minutes === args.leadMinutes);
  if (!option) {
    throw new Error(`leadMinutes must be one of: ${REMINDER_LEAD_MINUTES.join(", ")}.`);
  }
  const event = await requireEvent(context.accountId, args);
  const schedule = {
    eventStartAtMs: event.startAtMs,
    eventEndAtMs: event.endAtMs,
    recurrenceRule: event.recurrenceRule,
    recurrenceDates: event.recurrenceDates,
    excludedDates: event.excludedDates,
    startTimezone: event.startTimezone
  };
  if (!getEventOccurrenceInfo(schedule)?.isFuture) {
    throw new Error("The event is over; a reminder can only be scheduled on an upcoming event.");
  }
  const result = await upsertCalendarReminder(context.accountId, context.userId, {
    ...schedule,
    messageId: event.messageId,
    eventUid: event.eventUid,
    eventTitle: event.summary,
    eventLocation: event.location,
    eventDescription: event.description,
    leadMinutes: option.minutes,
    leadLabel: option.label
  });
  const zone = resolveTimeZone(context.account);
  return {
    ok: true,
    timeZone: zone,
    replaced: result.replaced,
    reminder: toMcpReminder(result.reminder, zone)
  };
}

export function registerCalendarTools(server: McpServer, resolveContext: ResolveCalendarContext) {
  server.registerTool(
    "list_calendar_events",
    {
      description:
        "List calendar events in a time range, soonest first. Recurring events are expanded into one entry per occurrence; all of them share the eventId of their series, whose first occurrence is seriesStart. An all-day entry has plain dates as start and end, end being its last day.",
      inputSchema: LIST_CALENDAR_EVENTS_SCHEMA,
      outputSchema: LIST_CALENDAR_EVENTS_OUTPUT_SCHEMA
    },
    async ({ accountId, ...args }) => {
      const result = await listEvents(await resolveContext(accountId), args);
      const header = `Returned ${result.events.length} calendar event occurrence(s) from ${result.rangeStart} to ${result.rangeEnd} (${result.timeZone})${result.truncated ? "; more matched than the limit allows" : ""}.`;
      return buildToolResult([header, ...result.events.map(formatEventLine)].join("\n"), result);
    }
  );

  server.registerTool(
    "get_calendar_event",
    {
      description:
        "Get one calendar event with its description, attendees, recurrence and the reminder scheduled on it.",
      inputSchema: EVENT_REFERENCE_SCHEMA,
      outputSchema: CALENDAR_EVENT_OUTPUT_SCHEMA
    },
    async ({ accountId, ...reference }) => {
      const context = await resolveContext(accountId);
      const result = await describeEvent(context, await requireEvent(context.accountId, reference));
      return buildToolResult(`Returned calendar event ${result.event.eventId}.`, result);
    }
  );

  server.registerTool(
    "create_calendar_event",
    {
      description:
        "Create a calendar event in the account's own calendar. It is a private entry: no invitation is sent to anyone.",
      inputSchema: CREATE_CALENDAR_EVENT_SCHEMA,
      outputSchema: CALENDAR_EVENT_OUTPUT_SCHEMA
    },
    async ({ accountId, ...args }) => {
      const result = await createEvent(await resolveContext(accountId), args);
      return buildToolResult(
        `Created calendar event ${result.event.eventId} starting ${result.event.start}.`,
        result
      );
    }
  );

  server.registerTool(
    "update_calendar_event",
    {
      description:
        "Change a calendar event that was created manually or over MCP (editable: true). Events that came from an email invitation or a CalDAV server are read-only here. Only the given fields change; an empty description, location or recurrenceRule clears it. A recurring event is changed as a whole series: start and end are those of its first occurrence (seriesStart), and a single occurrence cannot be moved on its own.",
      inputSchema: UPDATE_CALENDAR_EVENT_SCHEMA,
      outputSchema: CALENDAR_EVENT_OUTPUT_SCHEMA
    },
    async ({ accountId, ...args }) => {
      const result = await updateEvent(await resolveContext(accountId), args);
      return buildToolResult(`Updated calendar event ${result.event.eventId}.`, result);
    }
  );

  server.registerTool(
    "list_calendar_reminders",
    {
      description:
        "List the calendar reminders (notifications ahead of an event) scheduled for the authenticated user, next to fire first.",
      inputSchema: ACCOUNT_ID_ARG,
      outputSchema: LIST_CALENDAR_REMINDERS_OUTPUT_SCHEMA
    },
    async ({ accountId }) => {
      const context = await resolveContext(accountId);
      const zone = resolveTimeZone(context.account);
      const reminders = await listCalendarReminders(context.accountId, context.userId);
      return buildToolResult(`Returned ${reminders.length} calendar reminder(s).`, {
        ok: true,
        timeZone: zone,
        reminders: reminders.map((reminder) => toMcpReminder(reminder, zone))
      });
    }
  );

  server.registerTool(
    "set_calendar_reminder",
    {
      description:
        "Schedule the reminder for a calendar event, replacing the one already scheduled on it. Works for any upcoming event, including read-only ones.",
      inputSchema: SET_CALENDAR_REMINDER_SCHEMA,
      outputSchema: SET_CALENDAR_REMINDER_OUTPUT_SCHEMA
    },
    async ({ accountId, ...args }) => {
      const result = await setReminder(await resolveContext(accountId), args);
      return buildToolResult(
        `${result.replaced ? "Replaced" : "Scheduled"} reminder ${result.reminder.reminderId} (${result.reminder.leadLabel}), firing ${result.reminder.triggerAt}.`,
        result
      );
    }
  );

  server.registerTool(
    "delete_calendar_reminder",
    {
      description: "Delete one calendar reminder. The event itself is not touched.",
      inputSchema: DELETE_CALENDAR_REMINDER_SCHEMA,
      outputSchema: DELETE_CALENDAR_REMINDER_OUTPUT_SCHEMA
    },
    async ({ accountId, reminderId }) => {
      const context = await resolveContext(accountId);
      const deleted = await deleteCalendarReminderById(context.accountId, context.userId, reminderId);
      if (!deleted) {
        throw new Error("Calendar reminder not found");
      }
      return buildToolResult(`Deleted calendar reminder ${reminderId}.`, { ok: true, reminderId });
    }
  );
}
