import type { Message } from "./data";
import { resolveCurrentOrNextOccurrence } from "./reminderRecurrence";

const DAY_MS = 24 * 60 * 60 * 1000;

export const INVITE_DECK_GROUP_BY = "invite-date";
export const EVENT_GROUP_BY = "event";

export const DATE_GROUP_ORDER = ["Today", "Yesterday", "This Week", "Older"] as const;
export const INVITE_DECK_GROUP_ORDER = ["UPCOMING", "PAST"] as const;

export type InviteDeckEventTiming = {
  eventStartAtMs: number;
  eventEndAtMs?: number;
  startTimezone?: string;
  recurrenceRule?: string;
  recurrenceDates?: number[];
  excludedDates?: number[];
};

export type InviteDeckEventBounds = {
  eventFirstStartAtMs?: number;
  eventLastEndAtMs?: number | null;
};

function getLocalDateOrdinal(date: Date) {
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS);
}

export function buildWeekGroupKey(timestampMs: number) {
  const date = new Date(timestampMs);
  const year = date.getFullYear();
  const jan1 = new Date(year, 0, 1);
  const dayOfYear = getLocalDateOrdinal(date) - getLocalDateOrdinal(jan1);
  const jan1Weekday = jan1.getDay();
  const firstMondayOffset = jan1Weekday === 1 ? 0 : (8 - jan1Weekday) % 7;
  const week =
    dayOfYear < firstMondayOffset
      ? 0
      : Math.floor((dayOfYear - firstMondayOffset) / 7) + 1;
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/** Midnights that separate the groups relative to the current day. */
export type DayStarts = {
  today: number;
  yesterday: number;
  weekAgo: number;
};

/** Counts in calendar days, because a day with a clock change is not 24 hours long. */
export function getLocalDayStarts(timestampMs = Date.now()): DayStarts {
  const date = new Date(timestampMs);
  const startOfDaysAgo = (days: number) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate() - days).getTime();
  return { today: startOfDaysAgo(0), yesterday: startOfDaysAgo(1), weekAgo: startOfDaysAgo(7) };
}

/** Whether the groups are relative to the current day, so that they go stale at midnight. */
export function isTodayRelativeGroupBy(groupBy: string) {
  return groupBy === "date" || groupBy === INVITE_DECK_GROUP_BY;
}

/** The `dayStarts` value of a list request; `parseDayStarts` reads it back. */
export function serializeDayStarts({ today, yesterday, weekAgo }: DayStarts) {
  return [today, yesterday, weekAgo].join(",");
}

/**
 * Reads the client's day starts from a request. The server's time zone can
 * differ from the user's, so the groups have to change at the user's midnight.
 * Undefined (the server's own days apply) when the client sent none.
 */
export function parseDayStarts(value: unknown): DayStarts | undefined {
  if (typeof value !== "string") return undefined;
  const parts = value.split(",").map(Number);
  if (parts.length !== 3 || !parts.every(Number.isSafeInteger)) return undefined;
  const [today, yesterday, weekAgo] = parts;
  if (!(today > yesterday && yesterday > weekAgo && weekAgo > 0)) return undefined;
  return { today, yesterday, weekAgo };
}

export function buildTimeGroupKey(
  timestampMs: number,
  groupBy: string,
  dayStarts = getLocalDayStarts()
) {
  if (groupBy === INVITE_DECK_GROUP_BY) {
    return timestampMs >= dayStarts.today ? "UPCOMING" : "PAST";
  }

  if (groupBy === "date") {
    if (timestampMs >= dayStarts.today) return "Today";
    if (timestampMs >= dayStarts.yesterday) return "Yesterday";
    if (timestampMs >= dayStarts.weekAgo) return "This Week";
    return "Older";
  }

  return "All";
}

export function buildMessageGroupKey(
  message: Pick<Message, "dateValue" | "from" | "folderId">,
  groupBy: string,
  dateValueOverride?: number,
  dayStarts?: DayStarts
) {
  const effectiveDateValue =
    typeof dateValueOverride === "number" && Number.isFinite(dateValueOverride)
      ? dateValueOverride
      : message.dateValue;
  const date = new Date(effectiveDateValue);

  if (isTodayRelativeGroupBy(groupBy)) {
    return buildTimeGroupKey(effectiveDateValue, groupBy, dayStarts);
  }
  if (groupBy === EVENT_GROUP_BY) {
    return "Other";
  }
  if (groupBy === "week") {
    return buildWeekGroupKey(effectiveDateValue);
  }
  if (groupBy === "year") return String(date.getFullYear());
  if (groupBy === "domain") {
    const emailMatch = message.from.match(/<([^>]+)>/);
    const email = emailMatch ? emailMatch[1] : message.from;
    const domain = email.split("@")[1];
    return domain ? domain.toLowerCase() : "Unknown";
  }
  if (groupBy === "sender") return message.from;
  if (groupBy === "folder") return message.folderId;
  return "All";
}

export function sortGroupsForGroupBy<T extends { key: string }>(groups: T[], groupBy: string): T[] {
  const order =
    groupBy === "date"
      ? DATE_GROUP_ORDER
      : groupBy === INVITE_DECK_GROUP_BY
        ? INVITE_DECK_GROUP_ORDER
        : null;

  if (!order) return groups;

  const orderIndex = new Map<string, number>();
  order.forEach((key, index) => orderIndex.set(key, index));

  return [...groups].sort((left, right) => {
    const leftOrder = orderIndex.get(left.key) ?? Number.POSITIVE_INFINITY;
    const rightOrder = orderIndex.get(right.key) ?? Number.POSITIVE_INFINITY;
    return leftOrder - rightOrder;
  });
}

export function buildInviteDeckGroupKeyFromEvent(
  event: InviteDeckEventTiming,
  nowMs = Date.now()
) {
  return resolveCurrentOrNextOccurrence(event, nowMs) ? "UPCOMING" : "PAST";
}

export function buildInviteDeckGroupKeyFromBounds(
  event: InviteDeckEventBounds,
  nowMs = Date.now()
) {
  const eventFirstStartAtMs = Number(event.eventFirstStartAtMs);
  if (!Number.isFinite(eventFirstStartAtMs) || eventFirstStartAtMs <= 0) {
    return null;
  }
  if (event.eventLastEndAtMs === null || event.eventLastEndAtMs === undefined) {
    return "UPCOMING";
  }
  const eventLastEndAtMs = Number(event.eventLastEndAtMs);
  if (!Number.isFinite(eventLastEndAtMs) || eventLastEndAtMs <= 0) {
    return "UPCOMING";
  }
  return eventLastEndAtMs < nowMs ? "PAST" : "UPCOMING";
}
