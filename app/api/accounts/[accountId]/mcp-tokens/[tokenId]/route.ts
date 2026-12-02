import { deleteAccessTokenResponse } from "@/app/api/_helpers/accessTokenRoutes";
import type { AccountRouteParams } from "@/app/api/_helpers/accountContext";
import { deleteMcpToken } from "@/lib/serverDb";

export async function DELETE(request: Request, routeParams: AccountRouteParams) {
  return deleteAccessTokenResponse(request, routeParams, deleteMcpToken, "Token not found");
}
