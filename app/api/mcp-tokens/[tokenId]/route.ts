import { NextResponse } from "next/server";
import { readTokenIdParam } from "@/app/api/_helpers/accessTokenRoutes";
import { errorResponse } from "@/app/api/_helpers/response";
import { requireSessionOr401 } from "@/lib/auth";
import { deleteMcpTokenForUser, listAccessibleAccountIdsForUser } from "@/lib/serverDb";

type RouteParams = {
  params: Promise<{ tokenId?: string }>;
};

export async function DELETE(request: Request, { params }: RouteParams) {
  const session = requireSessionOr401(request);
  if (session instanceof NextResponse) return session;

  const tokenId = await readTokenIdParam(params);
  if (tokenId instanceof NextResponse) return tokenId;

  const accessibleAccountIds = await listAccessibleAccountIdsForUser(session.userId);
  const deleted = await deleteMcpTokenForUser(session.userId, accessibleAccountIds, tokenId);
  if (!deleted) return errorResponse("Token not found", 404);

  return NextResponse.json({ ok: true });
}
