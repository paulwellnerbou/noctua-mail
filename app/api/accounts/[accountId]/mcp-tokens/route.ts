import { randomUUID } from "crypto";
import { NextResponse } from "next/server";
import {
  listAccessTokensResponse,
  parseAccessTokenLabel
} from "@/app/api/_helpers/accessTokenRoutes";
import { getAccountIdFromParams, requireAccountContext, type AccountRouteParams } from "@/app/api/_helpers/accountContext";
import { createMcpAccessToken } from "@/lib/auth";
import type { AccountLabeledAccessTokenMetadata } from "@/lib/data";
import { insertMcpToken, listMcpTokens } from "@/lib/serverDb";

type CreateTokenBody = {
  label?: string;
  expiresAt?: number | null;
};

function normalizeExpiresAt(value: unknown) {
  if (value == null) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return Number.NaN;
  return Math.floor(parsed);
}

export async function GET(request: Request, routeParams: AccountRouteParams) {
  return listAccessTokensResponse(request, routeParams, listMcpTokens);
}

export async function POST(request: Request, { params }: AccountRouteParams) {
  const accountId = await getAccountIdFromParams(params);
  const context = await requireAccountContext(request, accountId);
  if (context instanceof NextResponse) {
    return context;
  }

  const body = (await request.json().catch(() => null)) as CreateTokenBody | null;
  const label = parseAccessTokenLabel(body?.label);
  if (label instanceof NextResponse) return label;
  const expiresAt = normalizeExpiresAt(body?.expiresAt);

  if (Number.isNaN(expiresAt)) {
    return NextResponse.json({ ok: false, message: "Invalid expiresAt" }, { status: 400 });
  }
  if (expiresAt != null && expiresAt <= Date.now()) {
    return NextResponse.json({ ok: false, message: "Token expiry must be in the future" }, { status: 400 });
  }

  try {
    const id = randomUUID();
    const createdAt = Date.now();
    const { rawToken, tokenHash, tokenSuffix } = createMcpAccessToken({
      tokenId: id,
      session: context.session,
      account: context.account,
      expiresAt
    });
    const token = await insertMcpToken({
      id,
      accountId: context.accountId,
      createdByUserId: context.session.userId,
      label,
      tokenHash,
      tokenSuffix,
      createdAt,
      expiresAt
    });
    const labeledToken: AccountLabeledAccessTokenMetadata = {
      ...token,
      accountEmail: context.account.email
    };
    return NextResponse.json({ ok: true, token: labeledToken, secret: rawToken }, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        message:
          error instanceof Error
            ? error.message
            : "Failed to create MCP token"
      },
      { status: 400 }
    );
  }
}
