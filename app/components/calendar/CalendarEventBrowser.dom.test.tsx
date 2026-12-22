// Runs only under `bun run test:dom`, which preloads happy-dom.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Theme } from "@radix-ui/themes";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import CalendarEventBrowser from "./CalendarEventBrowser";
import type { CalendarAccount } from "./calendarAccounts";

const originalFetch = globalThis.fetch;
const active: CalendarAccount = { id: "acc-1", name: "First", email: "first@example.test" };
const other: CalendarAccount = { id: "acc-2", name: "Second", email: "second@example.test" };

let postedTo: string[] = [];

beforeEach(() => {
  localStorage.clear();
  postedTo = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== "POST") return Response.json({ ok: true, items: [], conflicts: [] });
    const accountId = /accounts\/([^/]+)\//.exec(String(input))?.[1] ?? "";
    postedTo.push(accountId);
    return Response.json({
      ok: true,
      event: { ...(JSON.parse(String(init.body)) as object), id: "event", accountId }
    });
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  globalThis.fetch = originalFetch;
});

describe("CalendarEventBrowser", () => {
  it("creates events in another account while only the active one is shown", async () => {
    render(
      <Theme>
        <CalendarEventBrowser accountId={active.id} accounts={[active, other]} />
      </Theme>
    );
    fireEvent.click(await screen.findByRole("button", { name: "New event" }));

    const select = await screen.findByRole("combobox", { name: "Account" });
    expect(select.textContent).toBe(active.email);
    fireEvent.keyDown(select, { key: "ArrowDown" });
    fireEvent.keyDown(await screen.findByRole("option", { name: other.email }), { key: "Enter" });

    fireEvent.change(screen.getByPlaceholderText("Event title"), {
      target: { value: "Synthetic event" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    expect(await screen.findByText(`Event created in ${other.email}.`)).toBeTruthy();
    expect(postedTo).toEqual([other.id]);
  });
});
