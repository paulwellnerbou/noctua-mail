import { NextResponse } from "next/server";
import { requireSessionOr401 } from "@/lib/auth";
import { listAccessibleAccountIdsForUser, listActiveMcpTokensForUser } from "@/lib/serverDb";

// An MCP token reaches every account of its user, so the list is per user, not per account.
// Creating stays per account: the sealed token carries that account's credentials.
export async function GET(request: Request) {
  const session = requireSessionOr401(request);
  if (session instanceof NextResponse) return session;

  const accessibleAccountIds = await listAccessibleAccountIdsForUser(session.userId);
  const tokens = await listActiveMcpTokensForUser(session.userId, accessibleAccountIds);
  return NextResponse.json({ ok: true, tokens });
}
