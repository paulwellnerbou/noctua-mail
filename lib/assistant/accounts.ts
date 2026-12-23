import type { UserAssistantSettings } from "@/lib/db";
import { getAccountsForUser } from "@/lib/serverDb";

/** The accounts of the user that the assistant may work with. */
export async function getAssistantAccounts(userId: string, settings: UserAssistantSettings) {
  const accounts = await getAccountsForUser(userId);
  return accounts.filter((account) => !settings.excludedAccountIds.includes(account.id));
}
