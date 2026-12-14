import { redirect } from "next/navigation";
import { isLocalDevelopmentEnabled } from "@/lib/dev-mode";
import { type User } from "@/lib/generated/prisma/client";
import { CALENDAR_SETUP_PATH } from "@/lib/google-calendar/constants";

type CalendarSetupGuardUser = Pick<User, "calendarId">;

export async function redirectToCalendarSetupIfNeeded(
  user: CalendarSetupGuardUser,
): Promise<void> {
  if (user.calendarId || isLocalDevelopmentEnabled()) {
    return;
  }

  redirect(CALENDAR_SETUP_PATH);
}
