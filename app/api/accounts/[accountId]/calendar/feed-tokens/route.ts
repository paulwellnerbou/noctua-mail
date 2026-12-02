import { randomUUID } from "crypto";
import { NextResponse } from "next/server";
import {
  listAccessTokensResponse,
  parseAccessTokenLabel
} from "@/app/api/_helpers/accessTokenRoutes";
import {
  getAccountIdFromParams,
  requireAccountContext,
  type AccountRouteParams
} from "@/app/api/_helpers/accountContext";
import { createCalendarFeedToken } from "@/lib/auth";
import { insertCalendarFeedToken, listCalendarFeedTokens } from "@/lib/serverDb";

export async function GET(request: Request, routeParams: AccountRouteParams) {
  return listAccessTokensResponse(request, routeParams, listCalendarFeedTokens);
}

export async function POST(request: Request, { params }: AccountRouteParams) {
  const accountId = await getAccountIdFromParams(params);
  const context = await requireAccountContext(request, accountId);
  if (context instanceof NextResponse) return context;

  const body = (await request.json().catch(() => null)) as { label?: unknown } | null;
  const label = parseAccessTokenLabel(body?.label);
  if (label instanceof NextResponse) return label;

  const { rawToken, tokenHash, tokenSuffix } = createCalendarFeedToken();
  const token = await insertCalendarFeedToken({
    id: randomUUID(),
    accountId: context.accountId,
    createdByUserId: context.session.userId,
    label,
    tokenHash,
    tokenSuffix,
    createdAt: Date.now(),
    expiresAt: null
  });
  return NextResponse.json({ ok: true, token, secret: rawToken }, { status: 201 });
}
