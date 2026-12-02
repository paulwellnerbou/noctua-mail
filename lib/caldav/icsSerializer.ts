import type { CalendarEvent } from "@/lib/data";
import type { CalendarEventPreview } from "@/lib/calendar";
import {
  mergeCalendarParticipation,
  resolveCalendarParticipationFromPreview
} from "@/lib/calendarParticipation";
import { generateCalendarEventId } from "@/lib/calendarEventUids";
import { splitIcsContentLine } from "@/lib/icsContentLine";
import {
  isValidCalendarTimeZone,
  resolveCalendarTimeZoneId,
  toCalendarTimeZoneWallDate
} from "@/lib/calendarTimezones";

export const ICS_PRODID = "PRODID:-//Noctua Mail//Calendar//EN";

const pad2 = (value: number) => String(value).padStart(2, "0");

function formatIcsDay(date: Date): string {
  return `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}`;
}

function formatIcsDayTime(date: Date): string {
  return `${formatIcsDay(date)}T${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}`;
}

export function icsUtcStamp(date: Date): string {
  return `${formatIcsDayTime(date)}Z`;
}

type IcsDateForm = { param: string; format: (ms: number) => string };

/**
 * What to do with a zone name the runtime cannot resolve: "keep" it when the
 * surrounding ICS defines it in a VTIMEZONE, write "utc" when nothing does.
 * A name no TZID parameter can hold is written as "utc" either way.
 */
type UnresolvedZone = "keep" | "utc";

const UTC_DATE_FORM: IcsDateForm = { param: "", format: (ms) => icsUtcStamp(new Date(ms)) };

// The ICS parser reads a time in a zone it cannot resolve as process-local
// time, so the same components give back the wall time the source wrote.
function formatIcsProcessLocalDayTime(date: Date): string {
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}T${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
}

// RFC 5545 has no escape inside a parameter value: a backslash is literal,
// and a double quote or control character cannot be written at all.
const ICS_PARAM_UNWRITABLE = /["\u0000-\u0008\u000A-\u001F\u007F]/;

function quoteIcsParamValue(value: string): string {
  return /[,:;]/.test(value) ? `"${value}"` : value;
}

/** An identifier as a parameter value: written exactly, or not at all. */
function toIcsParamValue(value: string): string | null {
  return ICS_PARAM_UNWRITABLE.test(value) ? null : quoteIcsParamValue(value);
}

/**
 * Free text such as a display name as a parameter value. It need not survive
 * exactly, so what a parameter value cannot hold is replaced. Names read from
 * an invitation can hold a line break, which would end the content line.
 * A caret is doubled because RFC 6868 readers take it as an escape; the
 * escapes it offers for a quote and a line break are left unused, since a
 * reader without RFC 6868 would show them as written.
 */
export function toIcsParamText(value: string): string {
  return quoteIcsParamValue(
    value
      .replace(/\^/g, "^^")
      .replace(new RegExp(ICS_PARAM_UNWRITABLE, "g"), (character) =>
        character === '"' ? "'" : " "
      )
  );
}

/**
 * Value-type parameter and formatter shared by an event's date properties:
 * `VALUE=DATE` for all-day events, `TZID=` with the wall time in that zone
 * for zoned ones, plain UTC otherwise.
 */
function resolveIcsDateForm(
  allDay: boolean,
  timezone: string | undefined,
  unresolvedZone: UnresolvedZone
): IcsDateForm {
  if (allDay) {
    return { param: ";VALUE=DATE", format: (ms) => formatIcsDay(new Date(ms)) };
  }
  const zone = resolveCalendarTimeZoneId(timezone);
  if (zone && isValidCalendarTimeZone(zone)) {
    // A "Z" time needs no zone definition, a TZID=UTC one would.
    if (/^(etc\/)?utc$/i.test(zone)) return UTC_DATE_FORM;
    return {
      param: `;TZID=${zone}`,
      format: (ms) => formatIcsDayTime(toCalendarTimeZoneWallDate(new Date(ms), zone))
    };
  }
  const unresolved = timezone?.trim();
  const tzid = unresolved && unresolvedZone === "keep" ? toIcsParamValue(unresolved) : null;
  if (tzid) {
    return {
      param: `;TZID=${tzid}`,
      format: (ms) => formatIcsProcessLocalDayTime(new Date(ms))
    };
  }
  return UTC_DATE_FORM;
}

function buildIcsDtLine(
  name: "DTSTART" | "DTEND",
  ms: number,
  allDay: boolean,
  tz: string | undefined,
  unresolvedZone: UnresolvedZone
): string {
  const form = resolveIcsDateForm(allDay, tz, unresolvedZone);
  return `${name}${form.param}:${form.format(ms)}`;
}

/**
 * Build an RDATE/EXDATE line that carries the same value-type parameters as
 * the event's DTSTART, so the listed occurrences resolve to the same instants
 * the server stored. A bare `RDATE:`/`EXDATE:` would drop these and shift
 * which occurrence is added/excluded.
 */
function buildIcsDateListLine(
  name: "RDATE" | "EXDATE",
  values: number[],
  allDay: boolean,
  tz: string | undefined,
  unresolvedZone: UnresolvedZone
): string {
  const form = resolveIcsDateForm(allDay, tz, unresolvedZone);
  return `${name}${form.param}:${values.map(form.format).join(",")}`;
}

export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    // A bare CR would end the content line early.
    .replace(/\r\n?|\n/g, "\\n");
}

const ICS_LINE_OCTETS = 75;

function utf8Octets(codePoint: number) {
  if (codePoint < 0x80) return 1;
  if (codePoint < 0x800) return 2;
  return codePoint < 0x10000 ? 3 : 4;
}

/**
 * Fold a content line the RFC 5545 way: at most 75 octets per line, the
 * continuation marked by a leading space, and never inside a character.
 */
export function foldLine(line: string): string {
  const chunks: string[] = [];
  let chunk = "";
  let octets = 0;
  for (const character of line) {
    const size = utf8Octets(character.codePointAt(0) ?? 0);
    if (octets + size > ICS_LINE_OCTETS) {
      chunks.push(chunk);
      chunk = " ";
      octets = 1;
    }
    chunk += character;
    octets += size;
  }
  chunks.push(chunk);
  return chunks.join("\r\n");
}

/**
 * The VEVENT's property lines for an event serialized on its own. ORGANIZER
 * is left to the caller: it is stored as a display name, not as an address.
 */
export function buildVeventPropertyLines(event: CalendarEvent, stamp: Date): string[] {
  const lines: string[] = [
    `UID:${event.eventUid}`,
    `DTSTAMP:${icsUtcStamp(stamp)}`,
    buildIcsDtLine("DTSTART", event.startAtMs, event.allDay, event.startTimezone, "utc")
  ];
  if (event.endAtMs != null) {
    lines.push(buildIcsDtLine("DTEND", event.endAtMs, event.allDay, event.endTimezone, "utc"));
  }
  lines.push(`SUMMARY:${escapeIcsText(event.summary)}`);
  if (event.description) {
    lines.push(`DESCRIPTION:${escapeIcsText(event.description)}`);
  }
  if (event.location) {
    lines.push(`LOCATION:${escapeIcsText(event.location)}`);
  }
  if (event.status) {
    lines.push(`STATUS:${event.status.toUpperCase()}`);
  }
  if (event.recurrenceRule) {
    lines.push(`RRULE:${event.recurrenceRule}`);
  }
  if (event.recurrenceDates && event.recurrenceDates.length > 0) {
    lines.push(buildIcsDateListLine("RDATE", event.recurrenceDates, event.allDay, event.startTimezone, "utc"));
  }
  if (event.excludedDates && event.excludedDates.length > 0) {
    lines.push(buildIcsDateListLine("EXDATE", event.excludedDates, event.allDay, event.startTimezone, "utc"));
  }
  return lines;
}

export function calendarEventToIcs(event: CalendarEvent): string {
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    ICS_PRODID,
    "BEGIN:VEVENT",
    ...buildVeventPropertyLines(event, new Date())
  ];
  if (event.organizer) {
    lines.push(`ORGANIZER:${escapeIcsText(event.organizer)}`);
  }
  lines.push("END:VEVENT");
  lines.push("END:VCALENDAR");

  return lines.map(foldLine).join("\r\n");
}

function unfoldIcsLines(raw: string): string[] {
  const logical: string[] = [];
  for (const line of raw.split(/\r\n|\r|\n/)) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && logical.length > 0) {
      logical[logical.length - 1] += line.slice(1);
    } else if (line.length > 0) {
      logical.push(line);
    }
  }
  return logical;
}

function icsPropName(line: string): string {
  const match = line.match(/^([^;:]+)/);
  return match ? match[1].trim().toUpperCase() : "";
}

function icsLineValue(line: string): string {
  return (splitIcsContentLine(line)?.value ?? "").trim();
}

function icsComponentName(line: string): string {
  return icsLineValue(line).toUpperCase();
}

function parseIcsUtcDate(value: string): number | undefined {
  const m = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/);
  if (!m) return undefined;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
}

/** Read the remote-modification time from an ICS blob (for conflict display). */
export function parseIcsLastModified(ics: string): number | undefined {
  const lines = unfoldIcsLines(ics);
  // Scope to the master VEVENT so we don't pick up a VTIMEZONE's LAST-MODIFIED
  // (a common property there) and mislabel the event's change time.
  const master = findMasterVeventRange(lines);
  const scope = master ? lines.slice(master.start + 1, master.end) : lines;
  const pick = (name: string) => {
    const line = scope.find((l) => icsPropName(l) === name);
    if (!line) return undefined;
    return parseIcsUtcDate(icsLineValue(line));
  };
  return pick("LAST-MODIFIED") ?? pick("DTSTAMP");
}

/**
 * Locate the master VEVENT (the one without a RECURRENCE-ID) so per-occurrence
 * override components and VTIMEZONE blocks are left untouched when patching.
 */
function findMasterVeventRange(lines: string[]): { start: number; end: number } | null {
  let i = 0;
  while (i < lines.length) {
    if (icsPropName(lines[i]) === "BEGIN" && icsComponentName(lines[i]) === "VEVENT") {
      let j = i + 1;
      let hasRecurrenceId = false;
      while (j < lines.length) {
        const name = icsPropName(lines[j]);
        if (name === "RECURRENCE-ID") hasRecurrenceId = true;
        if (name === "END" && icsComponentName(lines[j]) === "VEVENT") break;
        j++;
      }
      if (j >= lines.length) return null;
      if (!hasRecurrenceId) return { start: i, end: j };
      i = j + 1;
    } else {
      i++;
    }
  }
  return null;
}

/** Set PARTSTAT on the ATTENDEE line that belongs to `email`, leaving others as-is. */
function normalizeCalAddress(value: string): string {
  return value.trim().replace(/^mailto:/i, "").toLowerCase();
}

function patchAttendeePartstat(line: string, email: string, partstat: string): string {
  const parts = splitIcsContentLine(line);
  if (!parts) return line;
  const { name, params, value } = parts;
  // Exact address match (after dropping the mailto: scheme) so an attendee
  // whose address merely contains the user's email isn't mis-targeted.
  if (normalizeCalAddress(value) !== normalizeCalAddress(email)) return line;
  const idx = params.findIndex((p) => p.toUpperCase().startsWith("PARTSTAT="));
  if (idx >= 0) params[idx] = `PARTSTAT=${partstat}`;
  else params.push(`PARTSTAT=${partstat}`);
  return `${[name, ...params].join(";")}:${value}`;
}

/**
 * Produce the ICS to push for a locally-edited CalDAV event by patching the
 * stored remote `rawIcs` in place — only the properties Noctua models are
 * replaced, so VALARM, X-props, other attendees, and unknown fields survive
 * the round-trip. Falls back to full serialization when no `rawIcs` exists
 * (locally-created events). SEQUENCE is bumped and DTSTAMP/LAST-MODIFIED
 * refreshed so the server and other clients see a newer revision.
 */
export function patchIcsForEvent(rawIcs: string | undefined, event: CalendarEvent): string {
  if (!rawIcs || !rawIcs.trim()) return calendarEventToIcs(event);
  const lines = unfoldIcsLines(rawIcs);
  const master = findMasterVeventRange(lines);
  if (!master) return calendarEventToIcs(event);

  let body = lines.slice(master.start + 1, master.end);

  // Mark only the VEVENT's *own* property lines (depth 0). Lines inside nested
  // subcomponents — VALARM and friends, which carry their own SUMMARY /
  // DESCRIPTION — must be left untouched, or patching the event would silently
  // strip alarm/reminder fields.
  const topLevelFlags = (allLines: string[]): boolean[] => {
    const flags: boolean[] = [];
    let depth = 0;
    for (const l of allLines) {
      const name = icsPropName(l);
      if (name === "BEGIN") {
        flags.push(false);
        depth++;
      } else if (name === "END") {
        depth--;
        flags.push(false);
      } else {
        flags.push(depth === 0);
      }
    }
    return flags;
  };

  const additions: string[] = [];
  const removeProp = (name: string) => {
    const tl = topLevelFlags(body);
    body = body.filter((l, i) => !(tl[i] && icsPropName(l) === name));
  };
  const setProp = (name: string, value: string | undefined, build: (v: string) => string) => {
    removeProp(name);
    if (value != null && value !== "") additions.push(build(value));
  };

  setProp("SUMMARY", event.summary, (v) => `SUMMARY:${escapeIcsText(v)}`);
  setProp("DESCRIPTION", event.description, (v) => `DESCRIPTION:${escapeIcsText(v)}`);
  setProp("LOCATION", event.location, (v) => `LOCATION:${escapeIcsText(v)}`);
  setProp("STATUS", event.status, (v) => `STATUS:${v.toUpperCase()}`);

  removeProp("DTSTART");
  additions.push(buildIcsDtLine("DTSTART", event.startAtMs, event.allDay, event.startTimezone, "keep"));
  removeProp("DTEND");
  if (event.endAtMs != null) {
    additions.push(buildIcsDtLine("DTEND", event.endAtMs, event.allDay, event.endTimezone, "keep"));
  }

  setProp("RRULE", event.recurrenceRule, (v) => `RRULE:${v}`);
  removeProp("RDATE");
  if (event.recurrenceDates?.length) {
    additions.push(buildIcsDateListLine("RDATE", event.recurrenceDates, event.allDay, event.startTimezone, "keep"));
  }
  removeProp("EXDATE");
  if (event.excludedDates?.length) {
    additions.push(buildIcsDateListLine("EXDATE", event.excludedDates, event.allDay, event.startTimezone, "keep"));
  }

  if (event.myAttendeeEmail && event.myPartstat) {
    const tl = topLevelFlags(body);
    body = body.map((l, i) =>
      tl[i] && icsPropName(l) === "ATTENDEE"
        ? patchAttendeePartstat(l, event.myAttendeeEmail!, event.myPartstat!)
        : l
    );
  }

  const tlSeq = topLevelFlags(body);
  const currentSeq = body
    .filter((l, i) => tlSeq[i] && icsPropName(l) === "SEQUENCE")
    .map((l) => parseInt(icsLineValue(l), 10))
    .filter((n) => Number.isFinite(n));
  removeProp("SEQUENCE");
  additions.push(`SEQUENCE:${(currentSeq.length ? Math.max(...currentSeq) : 0) + 1}`);

  const stamp = icsUtcStamp(new Date());
  removeProp("DTSTAMP");
  additions.push(`DTSTAMP:${stamp}`);
  removeProp("LAST-MODIFIED");
  additions.push(`LAST-MODIFIED:${stamp}`);

  // Insert the refreshed properties at the front of the VEVENT body so they
  // stay top-level (ahead of any VALARM), never nested inside a subcomponent.
  const out = [
    ...lines.slice(0, master.start + 1),
    ...additions,
    ...body,
    ...lines.slice(master.end)
  ];
  return out.map(foldLine).join("\r\n");
}

export function calendarPreviewToDbEvent(
  preview: CalendarEventPreview,
  accountId: string,
  sourceType: CalendarEvent["sourceType"],
  extra?: {
    calendarId?: string;
    remoteEtag?: string;
    remoteHref?: string;
    rawIcs?: string;
    messageId?: string;
    accountEmail?: string;
  }
): CalendarEvent {
  const now = Date.now();
  const participation = mergeCalendarParticipation(
    undefined,
    resolveCalendarParticipationFromPreview(preview, extra?.accountEmail)
  );
  return {
    id: generateCalendarEventId(),
    accountId,
    calendarId: extra?.calendarId,
    eventUid: preview.uid?.trim() || generateCalendarEventId(),
    summary: preview.summary?.trim() || "Untitled Event",
    description: preview.description?.trim() || undefined,
    location: preview.location?.trim() || undefined,
    startAtMs: preview.start?.getTime() ?? now,
    endAtMs: preview.end?.getTime(),
    allDay: preview.allDay,
    startTimezone: preview.startTimezone,
    endTimezone: preview.endTimezone,
    recurrenceRule: preview.recurrenceRule,
    recurrenceDates: preview.recurrenceDates?.map((d) => d.getTime()),
    excludedDates: preview.excludedDates?.map((d) => d.getTime()),
    status: preview.status,
    organizer: preview.organizer,
    attendees: participation.attendees,
    myPartstat: participation.myPartstat,
    myPartstatUpdatedAtMs: participation.myPartstatUpdatedAtMs,
    myAttendeeEmail: participation.myAttendeeEmail,
    replyRequested: participation.replyRequested,
    sourceType,
    messageId: extra?.messageId,
    remoteEtag: extra?.remoteEtag,
    remoteHref: extra?.remoteHref,
    rawIcs: extra?.rawIcs,
    createdAtMs: now,
    updatedAtMs: now
  };
}
