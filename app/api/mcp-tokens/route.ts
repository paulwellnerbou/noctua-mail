import { NextResponse } from "next/server";
import { requireSessionOr401 } from "@/lib/auth";
import type { AccountLabeledAccessTokenMetadata } from "@/lib/data";
import { getAccountsForUser, listActiveMcpTokensCreatedByUser } from "@/lib/serverDb";

// An MCP token reaches every account of its user, so the list is per user, not per account.
// Creating stays per account: the sealed token carries that account's credentials.
export async function GET(request: Request) {
  const session = requireSessionOr401(request);
  if (session instanceof NextResponse) return session;

  const [accounts, tokens] = await Promise.all([
    getAccountsForUser(session.userId),
    listActiveMcpTokensCreatedByUser(session.userId)
  ]);
  const emailByAccountId = new Map(accounts.map((account) => [account.id, account.email]));
  // A token on an account the user can no longer reach does not authenticate anymore.
  const labeledTokens = tokens.flatMap<AccountLabeledAccessTokenMetadata>((token) => {
    const accountEmail = emailByAccountId.get(token.accountId);
    return accountEmail === undefined ? [] : [{ ...token, accountEmail }];
  });

  return NextResponse.json({ ok: true, tokens: labeledTokens });
}
