import type { Account } from "@/lib/data";

export type CalendarAccount = Pick<Account, "id" | "name" | "email">;

const ACCOUNT_COLOR_COUNT = 8;

/** Class that sets --calendar-account-color; see fullcalendar-theme.css. */
export function calendarAccountColorClass(accounts: CalendarAccount[], accountId: string) {
  const index = accounts.findIndex((account) => account.id === accountId);
  return index < 0 ? "" : `calendar-account-color-${index % ACCOUNT_COLOR_COUNT}`;
}

/** Accounts can share a display name, so the email address identifies them. */
export function calendarAccountLabel(account: CalendarAccount) {
  return account.email.trim() || account.name.trim();
}

/**
 * The accounts whose events the calendar shows. `activeAccountId` stands on its
 * own until the account list has loaded; without one there is nothing to show.
 */
export function resolveVisibleCalendarAccounts(
  accounts: CalendarAccount[],
  activeAccountId: string,
  showAllAccounts: boolean
): CalendarAccount[] {
  if (!activeAccountId) return [];
  if (showAllAccounts && accounts.length > 1) return accounts;
  const active = accounts.find((account) => account.id === activeAccountId);
  return [active ?? { id: activeAccountId, name: "", email: "" }];
}
