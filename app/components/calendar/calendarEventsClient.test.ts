import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { fetchCalendarRangeEntries } from "./calendarEventsClient";

const START = Date.UTC(2026, 0, 5);
const END = Date.UTC(2026, 0, 12);

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** Answers each account's requests from `items`; an account without an entry is unreachable. */
function stubFetch(items: Record<string, { events: unknown[]; reminders: unknown[] }>) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const [, accountId, resource] = /\/accounts\/([^/]+)\/([^?]+)/.exec(String(input)) ?? [];
    const account = items[accountId];
    if (!account) throw new Error("offline");
    return Response.json({ items: resource === "reminders" ? account.reminders : account.events });
  }) as unknown as typeof fetch;
}

function event(accountId: string, eventUid: string) {
  return { id: `row-${eventUid}`, accountId, eventUid, summary: eventUid, startAtMs: START, allDay: false };
}

function reminder(accountId: string, eventUid: string) {
  return { id: `reminder-${eventUid}`, accountId, eventUid, eventTitle: eventUid, eventStartAtMs: START };
}

describe("fetchCalendarRangeEntries", () => {
  test("combines the accounts and drops reminders only for events of the same account", async () => {
    stubFetch({
      "acc-1": { events: [event("acc-1", "shared")], reminders: [reminder("acc-1", "shared")] },
      "acc-2": { events: [event("acc-2", "other")], reminders: [reminder("acc-2", "shared")] }
    });
    const { occurrences, reminders } = await fetchCalendarRangeEntries(["acc-1", "acc-2"], START, END);
    expect(occurrences.map(({ event }) => [event.accountId, event.eventUid])).toEqual([
      ["acc-1", "shared"],
      ["acc-2", "other"]
    ]);
    expect(reminders.map((item) => [item.accountId, item.eventUid])).toEqual([["acc-2", "shared"]]);
  });

  test("still returns the other accounts when one cannot be loaded", async () => {
    const consoleError = spyOn(console, "error").mockImplementation(() => {});
    try {
      stubFetch({ "acc-2": { events: [event("acc-2", "other")], reminders: [] } });
      const { occurrences } = await fetchCalendarRangeEntries(["acc-1", "acc-2"], START, END);
      expect(occurrences.map(({ event }) => event.accountId)).toEqual(["acc-2"]);
      expect(consoleError).toHaveBeenCalledTimes(1);
    } finally {
      consoleError.mockRestore();
    }
  });
});
