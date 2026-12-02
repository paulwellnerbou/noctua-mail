import { NextResponse } from "next/server";
import type { AccessTokenMetadata } from "@/lib/data";
import {
  getAccountIdFromParams,
  requireAccountContext,
  type AccountRouteParams
} from "./accountContext";
import { errorResponse } from "./response";

const MAX_ACCESS_TOKEN_LABEL_LENGTH = 120;

export function parseAccessTokenLabel(value: unknown): string | NextResponse {
  const label = typeof value === "string" ? value.trim() : "";
  if (!label) return errorResponse("Missing label", 400);
  if (label.length > MAX_ACCESS_TOKEN_LABEL_LENGTH) return errorResponse("Label is too long", 400);
  return label;
}

export async function readTokenIdParam(
  params: Promise<Record<string, string | string[] | undefined>>
): Promise<string | NextResponse> {
  const { tokenId: rawTokenId } = await params;
  const tokenId = typeof rawTokenId === "string" ? rawTokenId.trim() : "";
  if (!tokenId) return errorResponse("Missing tokenId", 400);
  return tokenId;
}

export async function listAccessTokensResponse(
  request: Request,
  { params }: AccountRouteParams,
  listTokens: (accountId: string) => Promise<AccessTokenMetadata[]>
) {
  const accountId = await getAccountIdFromParams(params);
  const context = await requireAccountContext(request, accountId);
  if (context instanceof NextResponse) return context;

  return NextResponse.json({ ok: true, tokens: await listTokens(context.accountId) });
}

export async function deleteAccessTokenResponse(
  request: Request,
  { params }: AccountRouteParams,
  deleteToken: (accountId: string, tokenId: string) => Promise<boolean>,
  notFoundMessage: string
) {
  const accountId = await getAccountIdFromParams(params);
  const context = await requireAccountContext(request, accountId);
  if (context instanceof NextResponse) return context;

  const tokenId = await readTokenIdParam(params);
  if (tokenId instanceof NextResponse) return tokenId;

  const deleted = await deleteToken(context.accountId, tokenId);
  if (!deleted) return errorResponse(notFoundMessage, 404);

  return NextResponse.json({ ok: true });
}
