import { describe, expect, test } from "bun:test";
import { calendarAccountColorClass, resolveVisibleCalendarAccounts } from "./calendarAccounts";

const first = { id: "acc-1", name: "Work", email: "work@example.test" };
const second = { id: "acc-2", name: "Home", email: "home@example.test" };

describe("resolveVisibleCalendarAccounts", () => {
  test("shows only the active account by default", () => {
    expect(resolveVisibleCalendarAccounts([first, second], "acc-2", false)).toEqual([second]);
  });

  test("shows every account when all are asked for", () => {
    expect(resolveVisibleCalendarAccounts([first, second], "acc-2", true)).toEqual([first, second]);
  });

  test("falls back to the active account while the list is still loading", () => {
    const visible = resolveVisibleCalendarAccounts([], "acc-2", true);
    expect(visible.map((account) => account.id)).toEqual(["acc-2"]);
  });

  test("shows no account before one is active", () => {
    expect(resolveVisibleCalendarAccounts([], "", false)).toEqual([]);
  });
});

test("accounts get distinct color classes, unknown accounts none", () => {
  const classes = ["acc-1", "acc-2"].map((id) => calendarAccountColorClass([first, second], id));
  expect(new Set(classes).size).toBe(2);
  expect(calendarAccountColorClass([first, second], "acc-3")).toBe("");
});
