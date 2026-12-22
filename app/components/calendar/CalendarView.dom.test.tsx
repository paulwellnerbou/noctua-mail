// Runs only under `bun run test:dom`, which preloads happy-dom.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import CalendarView from "./CalendarView";
import type { CalendarAccount } from "./calendarAccounts";

const originalFetch = globalThis.fetch;
const today = new Date();
const day = Date.UTC(today.getFullYear(), today.getMonth(), 15);

const first: CalendarAccount = { id: "acc-1", name: "First", email: "first@example.test" };
const second: CalendarAccount = { id: "acc-2", name: "Second", email: "second@example.test" };

beforeEach(() => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const accountId = /accounts\/([^/]+)\//.exec(String(input))?.[1];
    const items = String(input).includes("/calendar/events")
      ? [
          {
            id: "event",
            accountId,
            eventUid: `uid-${accountId}`,
            summary: `Synthetic ${accountId}`,
            startAtMs: day,
            endAtMs: day,
            allDay: true,
            sourceType: "local",
            createdAtMs: 1,
            updatedAtMs: 1
          }
        ]
      : [];
    return Response.json({ items });
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

const events = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>(".calendar-event")
];

async function hoverAll(container: HTMLElement, count: number) {
  await waitFor(() => expect(events(container)).toHaveLength(count));
  return events(container).map((el) => {
    fireEvent.mouseOver(el);
    fireEvent.mouseLeave(el);
    return el.title.split("\n").slice(2);
  });
}

describe("CalendarView tooltips", () => {
  it("name the account only while several accounts are shown", async () => {
    const calendar = (accounts: CalendarAccount[]) => (
      <CalendarView accounts={accounts} onCreateEvent={() => {}} />
    );
    const { container, rerender } = render(calendar([first]));
    expect(await hoverAll(container, 1)).toEqual([[]]);

    rerender(calendar([first, second]));
    expect((await hoverAll(container, 2)).flat().sort()).toEqual([first.email, second.email]);

    rerender(calendar([first]));
    expect(await hoverAll(container, 1)).toEqual([[]]);
  });
});
