import { deleteAccessTokenResponse } from "@/app/api/_helpers/accessTokenRoutes";
import type { AccountRouteParams } from "@/app/api/_helpers/accountContext";
import { deleteCalendarFeedToken } from "@/lib/serverDb";

export async function DELETE(request: Request, routeParams: AccountRouteParams) {
  return deleteAccessTokenResponse(
    request,
    routeParams,
    deleteCalendarFeedToken,
    "Feed link not found"
  );
}
