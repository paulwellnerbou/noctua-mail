import { RRule } from "rrule";
import type { AccountDateFormat, CalendarParticipationStatus } from "./data";
import {
  fromCalendarTimeZoneWallDate,
  isValidCalendarTimeZone,
  resolveCalendarTimeZoneId,
  toCalendarTimeZoneWallDate
} from "./calendarTimezones";
import { buildDerivedCalendarEventUid } from "./calendarEventUids";
import { splitIcsContentLine } from "./icsContentLine";
import { formatAccountIntl } from "./dateFormatting";

export type CalendarEventPreview = {
  uid?: string;
  summary?: string;
  description?: string;
  location?: string;
  status?: string;
  sequence?: number;
  organizer?: string;
  organizerEmail?: string;
  start?: Date;
  end?: Date;
  allDay: boolean;
  startTimezone?: string;
  endTimezone?: string;
  recurrenceRule?: string;
  recurrenceId?: Date;
  recurrenceIdTimezone?: string;
  recurrenceIdRange?: string;
  recurrenceDates?: Date[];
  excludedDates?: Date[];
  attendeeDetails?: CalendarAttendeePreview[];
};

export type CalendarAttendeePreview = {
  name?: string;
  email?: string;
  partstat?: CalendarParticipationStatus;
  rsvp?: boolean;
  role?: string;
};

export type ParsedCalendarInvite = {
  method?: string;
  events: CalendarEventPreview[];
};

export type ParseIcsOptions = {
  /** Zone for date-times that carry neither a TZID nor a Z suffix (floating times). */
  defaultTimeZone?: string | null;
};

type ParsedLine = {
  name: string;
  value: string;
  params: Record<string, string>;
};

type PendingCalendarDateValue = {
  value: string;
  tzid?: string;
  range?: string;
};

type CalendarEventDateFormatInput = {
  allDay?: boolean;
  timeZone?: string;
  dateFormat?: AccountDateFormat;
};

type CalendarEventRangeFormatInput = {
  allDay?: boolean;
  startTimeZone?: string;
  endTimeZone?: string;
  dateFormat?: AccountDateFormat;
};

function unfoldLines(input: string) {
  const lines = input.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const unfolded: string[] = [];
  lines.forEach((line) => {
    if ((line.startsWith(" ") || line.startsWith("\t")) && unfolded.length > 0) {
      unfolded[unfolded.length - 1] += line.slice(1);
      return;
    }
    unfolded.push(line);
  });
  return unfolded;
}

function parseContentLine(line: string): ParsedLine | null {
  const parts = splitIcsContentLine(line);
  if (!parts) return null;
  const { name, value } = parts;
  const params: Record<string, string> = {};
  parts.params.forEach((part) => {
    const eq = part.indexOf("=");
    if (eq < 0) {
      params[part.trim().toUpperCase()] = "";
      return;
    }
    const rawKey = part.slice(0, eq).trim().toUpperCase();
    const rawValue = part.slice(eq + 1).trim().replace(/^"|"$/g, "");
    params[rawKey] = rawValue;
  });
  return {
    name: name.trim().toUpperCase(),
    value,
    params
  };
}

function decodeIcsText(value: string) {
  if (!value.includes("\\")) return value;
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if (char !== "\\") {
      out += char;
      continue;
    }
    const next = value[i + 1];
    if (!next) {
      out += "\\";
      continue;
    }
    const lower = next.toLowerCase();
    if (lower === "n" || lower === "r") {
      out += "\n";
      i += 1;
      continue;
    }
    if (next === "," || next === ";" || next === "\\") {
      out += next;
      i += 1;
      continue;
    }
    out += next;
    i += 1;
  }
  return out;
}

export function formatCalendarEventDate(
  date?: Date,
  { allDay = false, timeZone, dateFormat }: CalendarEventDateFormatInput = {}
) {
  if (!date) return "";
  const dateOptions: Intl.DateTimeFormatOptions = {
    weekday: "short",
    year: "numeric",
    month: "short",
    day: "numeric"
  };
  const resolvedTimeZone = timeZone ? resolveCalendarTimeZoneId(timeZone) : undefined;
  const options: Intl.DateTimeFormatOptions = allDay
    ? { ...dateOptions, timeZone: "UTC" }
    : {
        ...dateOptions,
        hour: "numeric",
        minute: "2-digit",
        ...(resolvedTimeZone ? { timeZone: resolvedTimeZone } : {})
      };
  return formatAccountIntl(date, dateFormat, options);
}

function formatCalendarEventTime(
  date?: Date,
  {
    timeZone,
    dateFormat
  }: Pick<CalendarEventDateFormatInput, "timeZone" | "dateFormat"> = {}
) {
  if (!date) return "";
  const resolvedTimeZone = timeZone ? resolveCalendarTimeZoneId(timeZone) : undefined;
  const options: Intl.DateTimeFormatOptions = {
    hour: "numeric",
    minute: "2-digit",
    ...(resolvedTimeZone ? { timeZone: resolvedTimeZone } : {})
  };
  return formatAccountIntl(date, dateFormat, options);
}

function formatCalendarDateKey(
  date?: Date,
  { allDay = false, timeZone }: CalendarEventDateFormatInput = {}
) {
  if (!date) return "";
  // Match formatCalendarEventDate / formatCalendarEventTime: resolve
  // Windows zone names (e.g. "W. Europe Standard Time") to IANA before
  // handing them to Intl, otherwise the same-day comparison would silently
  // fall back to the system zone and mis-classify cross-day events.
  const resolvedTimeZone = timeZone ? resolveCalendarTimeZoneId(timeZone) : undefined;
  const options: Intl.DateTimeFormatOptions = allDay
    ? {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        timeZone: "UTC"
      }
    : {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        ...(resolvedTimeZone ? { timeZone: resolvedTimeZone } : {})
      };
  try {
    return new Intl.DateTimeFormat("en-CA", options).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-CA", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(date);
  }
}

export function formatCalendarEventRange(
  start?: Date,
  end?: Date,
  { allDay = false, startTimeZone, endTimeZone, dateFormat }: CalendarEventRangeFormatInput = {}
) {
  const startLabel = formatCalendarEventDate(start, {
    allDay,
    timeZone: startTimeZone,
    dateFormat
  });
  if (!startLabel || !end) return startLabel;

  const sameDay =
    formatCalendarDateKey(start, { allDay, timeZone: startTimeZone }) ===
    formatCalendarDateKey(end, { allDay, timeZone: endTimeZone ?? startTimeZone });
  const endLabel =
    sameDay && !allDay
      ? formatCalendarEventTime(end, {
          timeZone: endTimeZone ?? startTimeZone,
          dateFormat
        })
      : formatCalendarEventDate(end, {
          allDay,
          timeZone: endTimeZone ?? startTimeZone,
          dateFormat
        });

  if (!endLabel || endLabel === startLabel) return startLabel;
  return `${startLabel} – ${endLabel}`;
}

function parseMultiDateValues(value: string, tzid?: string, floatingTimeZone?: string) {
  return value
    .split(",")
    .map((part) => parseCalendarDate(part, tzid, floatingTimeZone).date)
    .filter((date): date is Date => Boolean(date));
}

function parseCalendarDate(
  value: string,
  tzid?: string,
  floatingTimeZone?: string
): { date?: Date; allDay: boolean; tzid?: string } {
  const trimmed = value.trim();
  if (!trimmed) return { allDay: false };
  const resolvedTimezone = resolveCalendarTimeZoneId(tzid);
  const displayTimezone = resolvedTimezone ?? tzid?.trim();

  if (/^\d{8}$/.test(trimmed)) {
    const year = Number(trimmed.slice(0, 4));
    const month = Number(trimmed.slice(4, 6)) - 1;
    const day = Number(trimmed.slice(6, 8));
    return {
      allDay: true,
      date: new Date(Date.UTC(year, month, day)),
      tzid: displayTimezone
    };
  }

  const match = trimmed.match(
    /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/i
  );
  if (!match) {
    return { allDay: false, tzid };
  }
  const [, y, m, d, hh, mm, ss, utc] = match;
  if (utc) {
    return {
      allDay: false,
      date: new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss))),
      tzid: "UTC"
    };
  }
  if (resolvedTimezone && isValidCalendarTimeZone(resolvedTimezone)) {
    const wallDate = new Date(
      Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss))
    );
    return {
      allDay: false,
      date: fromCalendarTimeZoneWallDate(wallDate, resolvedTimezone),
      tzid: resolvedTimezone
    };
  }
  // A floating time without any TZID means "local wall time"; on a server
  // that is whatever zone the process happens to run in, so callers supply
  // the zone the account lives in instead.
  if (!tzid?.trim() && floatingTimeZone) {
    const wallDate = new Date(
      Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss))
    );
    return {
      allDay: false,
      date: fromCalendarTimeZoneWallDate(wallDate, floatingTimeZone),
      tzid: floatingTimeZone
    };
  }
  return {
    allDay: false,
    date: new Date(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss)),
    tzid: displayTimezone
  };
}

// A parameter value's only escapes are the caret ones of RFC 6868. Stored
// invitations also carry names written with text escapes, so `\\` and `\,`
// are undone too; any other backslash is part of the name.
function decodeIcsParamText(value: string) {
  return value
    .replace(/\\([\\,])/g, "$1")
    .replace(/\^([n'^])/g, (_match, code: string) =>
      code === "n" ? "\n" : code === "'" ? '"' : "^"
    );
}

function parseOrganizer(value: string, params: Record<string, string>) {
  const name = decodeIcsParamText(params.CN ?? "").trim();
  if (name) return name;
  const normalized = value.replace(/^mailto:/i, "").trim();
  return decodeIcsText(normalized);
}

function parseCalendarEmailAddress(value: string) {
  const normalized = decodeIcsText(value.replace(/^mailto:/i, "").trim());
  return normalized || undefined;
}

function normalizeParticipationStatus(value?: string) {
  const normalized = value?.trim().toUpperCase();
  if (!normalized) return undefined;
  if (
    normalized === "NEEDS-ACTION" ||
    normalized === "ACCEPTED" ||
    normalized === "DECLINED" ||
    normalized === "TENTATIVE" ||
    normalized === "DELEGATED"
  ) {
    return normalized as CalendarParticipationStatus;
  }
  return undefined;
}

function parseBooleanParam(value?: string) {
  const normalized = value?.trim().toUpperCase();
  if (normalized === "TRUE") return true;
  if (normalized === "FALSE") return false;
  return undefined;
}

function parseAttendee(value: string, params: Record<string, string>): CalendarAttendeePreview {
  const name = decodeIcsParamText(params.CN ?? "").trim() || undefined;
  return {
    name,
    email: parseCalendarEmailAddress(value),
    partstat: normalizeParticipationStatus(params.PARTSTAT),
    rsvp: parseBooleanParam(params.RSVP),
    role: decodeIcsText(params.ROLE ?? "").trim() || undefined
  };
}

export function parseIcsInvite(source: string, options?: ParseIcsOptions): ParsedCalendarInvite {
  if (!source.trim()) return { events: [] };
  const floatingTimeZone = resolveCalendarTimeZoneId(options?.defaultTimeZone ?? undefined);
  const lines = unfoldLines(source);
  const events: CalendarEventPreview[] = [];
  let method: string | undefined;
  let current: CalendarEventPreview | null = null;
  let pendingDates:
    | {
        defaultTimezone?: string;
        start?: PendingCalendarDateValue;
        end?: PendingCalendarDateValue;
        recurrenceId?: PendingCalendarDateValue;
        recurrenceDates: PendingCalendarDateValue[];
        excludedDates: PendingCalendarDateValue[];
      }
    | null = null;

  lines.forEach((line) => {
    const parsed = parseContentLine(line);
    if (!parsed) return;
    if (parsed.name === "METHOD") {
      const nextMethod = decodeIcsText(parsed.value).trim().toUpperCase();
      if (nextMethod) {
        method = nextMethod;
      }
      return;
    }
    if (parsed.name === "BEGIN" && parsed.value.toUpperCase() === "VEVENT") {
      current = { allDay: false };
      pendingDates = {
        recurrenceDates: [],
        excludedDates: []
      };
      return;
    }
    if (parsed.name === "END" && parsed.value.toUpperCase() === "VEVENT") {
      if (current) {
        const event = current;
        const fallbackTimezone = pendingDates?.defaultTimezone;
        if (pendingDates?.start) {
          const parsedDate = parseCalendarDate(
            pendingDates.start.value,
            pendingDates.start.tzid ?? fallbackTimezone,
            floatingTimeZone
          );
          event.start = parsedDate.date;
          event.startTimezone = parsedDate.tzid;
          event.allDay = parsedDate.allDay;
        }
        if (pendingDates?.end) {
          const parsedDate = parseCalendarDate(
            pendingDates.end.value,
            pendingDates.end.tzid ?? fallbackTimezone,
            floatingTimeZone
          );
          event.end = parsedDate.date;
          event.endTimezone = parsedDate.tzid;
        }
        if (pendingDates?.recurrenceId) {
          const parsedDate = parseCalendarDate(
            pendingDates.recurrenceId.value,
            pendingDates.recurrenceId.tzid ?? fallbackTimezone,
            floatingTimeZone
          );
          event.recurrenceId = parsedDate.date;
          event.recurrenceIdTimezone = parsedDate.tzid;
          event.recurrenceIdRange = pendingDates.recurrenceId.range;
        }
        if (pendingDates && pendingDates.excludedDates.length > 0) {
          const dates = pendingDates.excludedDates
            .flatMap((entry) =>
              parseMultiDateValues(
                entry.value,
                entry.tzid ?? event.startTimezone ?? fallbackTimezone,
                floatingTimeZone
              )
            );
          if (dates.length > 0) {
            event.excludedDates = dates;
          }
        }
        if (pendingDates && pendingDates.recurrenceDates.length > 0) {
          const dates = pendingDates.recurrenceDates
            .flatMap((entry) =>
              parseMultiDateValues(
                entry.value,
                entry.tzid ?? event.startTimezone ?? fallbackTimezone,
                floatingTimeZone
              )
            );
          if (dates.length > 0) {
            event.recurrenceDates = dates;
          }
        }
        if (!event.uid?.trim() && pendingDates?.start) {
          event.uid = buildDerivedCalendarEventUid({
            startValue: pendingDates.start.value,
            startTzid: pendingDates.start.tzid,
            endValue: pendingDates.end?.value,
            endTzid: pendingDates.end?.tzid,
            recurrenceIdValue: pendingDates.recurrenceId?.value,
            summary: event.summary
          });
        }
        events.push(event);
      }
      current = null;
      pendingDates = null;
      return;
    }
    if (!current) return;

    const value = decodeIcsText(parsed.value);
    if (parsed.name === "UID") current.uid = value;
    if (parsed.name === "SUMMARY") current.summary = value;
    if (parsed.name === "DESCRIPTION") current.description = value;
    if (parsed.name === "LOCATION") current.location = value;
    if (parsed.name === "STATUS") current.status = value;
    if (parsed.name === "SEQUENCE") {
      const sequence = Number.parseInt(value, 10);
      if (Number.isFinite(sequence)) current.sequence = sequence;
    }
    if (parsed.name === "ORGANIZER") {
      current.organizer = parseOrganizer(value, parsed.params);
      current.organizerEmail = parseCalendarEmailAddress(value);
    }
    if (parsed.name === "ATTENDEE") {
      current.attendeeDetails = [...(current.attendeeDetails ?? []), parseAttendee(value, parsed.params)];
    }
    if (parsed.name === "TZID") {
      const defaultTimezone = resolveCalendarTimeZoneId(value) ?? value.trim();
      pendingDates!.defaultTimezone = defaultTimezone || undefined;
    }
    if (parsed.name === "RRULE") current.recurrenceRule = value.toUpperCase();
    if (parsed.name === "EXDATE") {
      pendingDates!.excludedDates.push({
        value: parsed.value,
        tzid: parsed.params.TZID
      });
    }
    if (parsed.name === "RDATE") {
      pendingDates!.recurrenceDates.push({
        value: parsed.value,
        tzid: parsed.params.TZID
      });
    }
    if (parsed.name === "RECURRENCE-ID") {
      pendingDates!.recurrenceId = {
        value: parsed.value,
        tzid: parsed.params.TZID,
        range: parsed.params.RANGE?.trim().toUpperCase() || undefined
      };
    }
    if (parsed.name === "DTSTART") {
      pendingDates!.start = {
        value: parsed.value,
        tzid: parsed.params.TZID
      };
    }
    if (parsed.name === "DTEND") {
      pendingDates!.end = {
        value: parsed.value,
        tzid: parsed.params.TZID
      };
    }
  });

  return { method, events };
}

export function parseIcsEvents(source: string, options?: ParseIcsOptions): CalendarEventPreview[] {
  if (!source.trim()) return [];
  return parseIcsInvite(source, options).events;
}

function parseRRuleFields(rule: string) {
  const out: Record<string, string> = {};
  rule
    .split(";")
    .map((segment) => segment.trim())
    .filter(Boolean)
    .forEach((segment) => {
      const eq = segment.indexOf("=");
      if (eq < 0) return;
      const key = segment.slice(0, eq).trim().toUpperCase();
      const value = segment.slice(eq + 1).trim();
      if (!key || !value) return;
      out[key] = value;
    });
  return out;
}

function formatRecurrenceBoundaryDate(
  event: CalendarEventPreview,
  value: Date,
  dateFormat?: AccountDateFormat
) {
  return formatAccountIntl(value, dateFormat, {
    dateStyle: "medium",
    ...(event.allDay
      ? { timeZone: "UTC" }
      : (() => {
          const resolved = resolveCalendarTimeZoneId(event.startTimezone);
          return resolved ? { timeZone: resolved } : {};
        })())
  });
}

function formatTimeZoneLabel(timeZone: string, referenceDate: Date) {
  const resolved = resolveCalendarTimeZoneId(timeZone) ?? timeZone;
  const city = resolved.includes("/") ? resolved.split("/").pop()?.replace(/_/g, " ") ?? resolved : resolved;
  if (!isValidCalendarTimeZone(resolved)) return city;
  try {
    const parts = new Intl.DateTimeFormat(undefined, {
      timeZone: resolved,
      timeZoneName: "short"
    }).formatToParts(referenceDate);
    const zoneName = parts.find((part) => part.type === "timeZoneName")?.value ?? "";
    if (!zoneName) return city;
    if (zoneName.startsWith("GMT") || zoneName.startsWith("UTC")) {
      return city ? `${zoneName} - ${city}` : zoneName;
    }
    return zoneName;
  } catch {
    return city;
  }
}

function capitalizeFirstLetter(value: string) {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function parseRecurrenceRule(event: CalendarEventPreview): RRule | null {
  const recurrenceRule = event.recurrenceRule?.trim();
  if (!recurrenceRule) return null;
  try {
    const normalizedRule = recurrenceRule.toUpperCase().startsWith("RRULE:")
      ? recurrenceRule.slice(6).trim()
      : recurrenceRule;
    const parsed = RRule.fromString(normalizedRule);
    if (!event.start) return parsed;
    const parsedTzid =
      typeof parsed.origOptions.tzid === "string" ? parsed.origOptions.tzid : undefined;
    const ruleTimeZone =
      resolveCalendarTimeZoneId(event.startTimezone) ?? resolveCalendarTimeZoneId(parsedTzid);
    return new RRule({
      ...parsed.origOptions,
      dtstart: ruleTimeZone ? toCalendarTimeZoneWallDate(event.start, ruleTimeZone) : event.start,
      tzid: ruleTimeZone ?? parsed.origOptions.tzid
    });
  } catch {
    return null;
  }
}

function buildRecurrenceFallbackLabel(recurrenceRule: string) {
  const fields = parseRRuleFields(recurrenceRule);
  const freq = (fields.FREQ ?? "").toUpperCase();
  const interval = Math.max(1, Number(fields.INTERVAL ?? 1) || 1);
  if (freq === "DAILY") return interval === 1 ? "Daily" : `Every ${interval} days`;
  if (freq === "WEEKLY") return interval === 1 ? "Weekly" : `Every ${interval} weeks`;
  if (freq === "MONTHLY") return interval === 1 ? "Monthly" : `Every ${interval} months`;
  if (freq === "YEARLY") return interval === 1 ? "Yearly" : `Every ${interval} years`;
  return "Repeats";
}

export function buildCalendarRecurrenceSummary(
  event: CalendarEventPreview,
  dateFormat?: AccountDateFormat
): string | null {
  const recurrenceRule = event.recurrenceRule?.trim();
  if (!recurrenceRule) return null;
  const parsedRule = parseRecurrenceRule(event);
  const fallbackFields = parseRRuleFields(recurrenceRule);
  const rawBase = (() => {
    if (!parsedRule) return buildRecurrenceFallbackLabel(recurrenceRule);
    const asText = parsedRule.toText().trim();
    return asText ? capitalizeFirstLetter(asText) : buildRecurrenceFallbackLabel(recurrenceRule);
  })();
  // rrule.js's toText() always emits dates in English (e.g. "until May 6,
  // 2026"). Strip that segment out of the base text and re-emit it from our
  // account-format-aware formatter so locale settings apply.
  const untilTextMatch = rawBase.match(/^(.*?)(?:,\s*)?\s+until\s+.+$/i);
  const base = untilTextMatch?.[1]?.trim().replace(/[,\s]+$/g, "") || rawBase;

  const details: string[] = [];
  if (event.start) {
    details.push(`starting ${formatRecurrenceBoundaryDate(event, event.start, dateFormat)}`);
  }

  const untilDate = parsedRule?.options.until;
  if (untilDate instanceof Date) {
    details.push(`until ${formatRecurrenceBoundaryDate(event, untilDate, dateFormat)}`);
  } else {
    const untilRaw = (fallbackFields.UNTIL ?? "").trim();
    if (untilRaw) {
      const fallbackUntilDate = parseCalendarDate(untilRaw, event.startTimezone).date;
      if (fallbackUntilDate) {
        details.push(`until ${formatRecurrenceBoundaryDate(event, fallbackUntilDate, dateFormat)}`);
      }
    }
  }

  const count =
    typeof parsedRule?.options.count === "number" && parsedRule.options.count > 0
      ? parsedRule.options.count
      : Number(fallbackFields.COUNT ?? 0);
  if (Number.isFinite(count) && count > 0 && !(untilDate instanceof Date)) {
    details.push(`for ${count} ${count === 1 ? "occurrence" : "occurrences"}`);
  }

  if ((event.recurrenceDates?.length ?? 0) > 0) {
    details.push(
      `including ${event.recurrenceDates!.length} extra date${event.recurrenceDates!.length === 1 ? "" : "s"}`
    );
  }
  if ((event.excludedDates?.length ?? 0) > 0) {
    details.push(
      `excluding ${event.excludedDates!.length} date${event.excludedDates!.length === 1 ? "" : "s"}`
    );
  }

  const timeZoneSuffix =
    !event.allDay && event.startTimezone && event.start
      ? ` (${formatTimeZoneLabel(event.startTimezone, event.start)})`
      : "";

  if (details.length === 0) {
    return `${base}${timeZoneSuffix}`;
  }
  const detailsText = details.join(", ");
  if (base.toLowerCase().endsWith(detailsText.toLowerCase())) {
    return `${base}${timeZoneSuffix}`;
  }
  return `${base}, ${detailsText}${timeZoneSuffix}`;
}
