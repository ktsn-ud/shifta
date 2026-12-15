import { after } from "next/server";
import { isLocalDevelopmentEnabled } from "@/lib/dev-mode";
import {
  buildDisabledSyncResponse,
  buildPendingSyncResponse,
  type SyncResponsePayload,
} from "./sync-response";

export function scheduleCalendarSync(
  task: () => Promise<void>,
): SyncResponsePayload {
  if (isLocalDevelopmentEnabled()) {
    return buildDisabledSyncResponse();
  }

  after(task);
  return buildPendingSyncResponse();
}
