import { requireCurrentUser } from "@/lib/api/current-user";
import { jsonError, verifyMutationRequest } from "@/lib/api/http";
import { retryShiftSync } from "@/lib/google-calendar/syncStatus";
import { jsonNoStore } from "@/lib/api/cache-control";
import { isLocalDevelopmentEnabled } from "@/lib/dev-mode";
import { LOCAL_DEVELOPMENT_CALENDAR_DISABLED_MESSAGE } from "@/lib/google-calendar/constants";

type Context = {
  params: Promise<{ id: string }>;
};

export async function POST(request: Request, context: Context) {
  try {
    const csrfError = verifyMutationRequest(request);
    if (csrfError) {
      return csrfError;
    }

    const current = await requireCurrentUser();
    if ("response" in current) {
      return current.response;
    }

    if (isLocalDevelopmentEnabled()) {
      return jsonError(LOCAL_DEVELOPMENT_CALENDAR_DISABLED_MESSAGE, 409);
    }

    const { id } = await context.params;
    const result = await retryShiftSync(id, current.user.id);

    if (result.ok) {
      return jsonNoStore({
        success: true,
        googleEventId: result.googleEventId,
      });
    }

    return jsonError(
      result.errorMessage,
      result.requiresSignOut ? 401 : result.requiresCalendarSetup ? 409 : 502,
      {
        code: result.errorCode ?? "GOOGLE_SYNC_FAILED",
        requiresCalendarSetup: result.requiresCalendarSetup,
        requiresSignOut: result.requiresSignOut,
      },
      result.requiresSignOut
        ? {
            headers: {
              "Cache-Control": "no-store",
            },
          }
        : undefined,
    );
  } catch (error) {
    console.error("POST /api/shifts/:id/retry-sync failed", error);
    return jsonError("Google Calendar の再同期に失敗しました", 500);
  }
}
