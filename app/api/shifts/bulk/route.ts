import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireCurrentUser } from "@/lib/api/current-user";
import { consumeBulkShiftCreateRateLimit } from "@/lib/api/bulk-shift-rate-limit";
import {
  DATE_ONLY_REGEX,
  isValidDateOnly,
  TIME_ONLY_REGEX,
} from "@/lib/api/date-time";
import {
  jsonError,
  parseJsonBody,
  verifyMutationRequest,
} from "@/lib/api/http";
import { requireOwnedWorkplace } from "@/lib/api/workplace";
import { syncShiftsAfterBulkCreate } from "@/lib/google-calendar/syncStatus";
import { prisma } from "@/lib/prisma";
import { jsonNoStore } from "@/lib/api/cache-control";
import { revalidateShiftDomainTags } from "@/lib/cache/revalidate";
import { resolveAffectedPaymentMonthKeys } from "@/lib/payroll/affected-payment-month";
import { scheduleCalendarSync } from "@/lib/google-calendar/schedule-sync";
import { isLocalDevelopmentEnabled } from "@/lib/dev-mode";
import {
  BULK_SHIFT_LIMIT_MESSAGE,
  MAX_BULK_SHIFT_COUNT,
} from "@/lib/validation/batch-limits";
import {
  BREAK_MINUTES_INTEGER_MESSAGE,
  BREAK_MINUTES_RANGE_MESSAGE,
  MAX_BREAK_MINUTES,
} from "@/lib/shifts/break-validation";
import {
  buildShiftData,
  createBulkLessonTimeRangeResolver,
  type BuiltShiftData,
  lessonRangeSchema,
  type LessonTimeRangeResolver,
  shiftCommentSchema,
  transportationAllowanceSchema,
  ShiftValidationError,
  type ShiftInput,
} from "../_shared";

export { PATCH } from "../bulk-edit/route";

export const maxDuration = 60;

const bulkShiftItemSchema = z.strictObject({
  date: z
    .string()
    .regex(DATE_ONLY_REGEX, "YYYY-MM-DD形式で入力してください")
    .refine(isValidDateOnly, "実在する日付を入力してください"),
  shiftType: z.enum(["NORMAL", "LESSON"]),
  comment: shiftCommentSchema,
  startTime: z
    .string()
    .regex(TIME_ONLY_REGEX, "HH:MM形式で入力してください")
    .optional(),
  endTime: z
    .string()
    .regex(TIME_ONLY_REGEX, "HH:MM形式で入力してください")
    .optional(),
  breakMinutes: z.coerce
    .number()
    .int(BREAK_MINUTES_INTEGER_MESSAGE)
    .min(0, BREAK_MINUTES_RANGE_MESSAGE)
    .max(MAX_BREAK_MINUTES, BREAK_MINUTES_RANGE_MESSAGE)
    .default(0),
  transportationAllowance: transportationAllowanceSchema,
  lessonRange: lessonRangeSchema.optional(),
});

const bulkCreateSchema = z.strictObject({
  workplaceId: z.string().min(1),
  shifts: z
    .array(bulkShiftItemSchema)
    .min(1)
    .max(MAX_BULK_SHIFT_COUNT, BULK_SHIFT_LIMIT_MESSAGE),
});

type CreatedShift = {
  id: string;
};

type BulkShiftItem = z.infer<typeof bulkShiftItemSchema>;

class BulkShiftBuildError extends Error {
  constructor(
    readonly index: number,
    readonly date: string,
    detail: string,
  ) {
    super(detail);
    this.name = "BulkShiftBuildError";
  }
}

async function createShiftsInTransaction(
  builtItems: BuiltShiftData[],
): Promise<CreatedShift[]> {
  if (builtItems.length === 0) {
    return [];
  }

  const local = isLocalDevelopmentEnabled();
  const shiftRows = builtItems.map((built) => ({
    id: randomUUID(),
    ...built.shiftData,
    ...(local ? { googleSyncStatus: "DISABLED" } : {}),
  }));

  const lessonRangeRows = builtItems.flatMap((built, index) => {
    const shiftId = shiftRows[index]?.id;
    if (!built.lessonRange || !shiftId) {
      return [];
    }

    return [
      {
        shiftId,
        timetableSetId: built.lessonRange.timetableSetId,
        startPeriod: built.lessonRange.startPeriod,
        endPeriod: built.lessonRange.endPeriod,
      },
    ];
  });

  await prisma.$transaction(async (tx) => {
    await tx.shift.createMany({ data: shiftRows });

    if (lessonRangeRows.length > 0) {
      await tx.shiftLessonRange.createMany({
        data: lessonRangeRows.map((row) => ({
          id: randomUUID(),
          shiftId: row.shiftId,
          timetableSetId: row.timetableSetId,
          startPeriod: row.startPeriod,
          endPeriod: row.endPeriod,
        })),
      });
    }
  });

  return shiftRows.map((row) => ({ id: row.id }));
}

async function buildBulkShiftItems(input: {
  workplaceId: string;
  workplaceType: "GENERAL" | "CRAM_SCHOOL";
  shifts: BulkShiftItem[];
  lessonTimeRangeResolver?: LessonTimeRangeResolver;
}): Promise<BuiltShiftData[]> {
  const { lessonTimeRangeResolver, shifts, workplaceId, workplaceType } = input;

  return Promise.all(
    shifts.map(async (item, index) => {
      try {
        return await buildShiftData(
          {
            ...(item as Omit<ShiftInput, "workplaceId">),
            workplaceId,
          },
          workplaceType,
          {
            lessonTimeRangeResolver,
          },
        );
      } catch (error) {
        if (error instanceof ShiftValidationError) {
          throw new BulkShiftBuildError(index, item.date, error.message);
        }

        throw error;
      }
    }),
  );
}

export async function POST(request: Request) {
  try {
    const current = await requireCurrentUser();
    if ("response" in current) {
      return current.response;
    }

    const csrfError = verifyMutationRequest(request);
    if (csrfError) {
      return csrfError;
    }

    const rateLimit = consumeBulkShiftCreateRateLimit(current.user.id);
    if (!rateLimit.allowed) {
      return jsonError(
        "一括シフト登録の回数が多すぎます。しばらくしてからもう一度お試しください。",
        429,
        undefined,
        {
          headers: {
            "Retry-After": String(rateLimit.retryAfterSeconds),
          },
        },
      );
    }

    const body = await parseJsonBody(request, bulkCreateSchema);
    if (!body.success) {
      return body.response;
    }

    const workplaceResult = await requireOwnedWorkplace(
      body.data.workplaceId,
      current.user.id,
    );
    if ("response" in workplaceResult) {
      return workplaceResult.response;
    }

    const lessonTimeRangeResolver = await createBulkLessonTimeRangeResolver(
      body.data.shifts.flatMap((shift) =>
        shift.shiftType === "LESSON" && shift.lessonRange
          ? [
              {
                workplaceId: body.data.workplaceId,
                lessonRange: shift.lessonRange,
              },
            ]
          : [],
      ),
    );

    let builtItems: BuiltShiftData[];
    try {
      builtItems = await buildBulkShiftItems({
        workplaceId: body.data.workplaceId,
        workplaceType: workplaceResult.workplace.type,
        shifts: body.data.shifts,
        lessonTimeRangeResolver,
      });
    } catch (error) {
      if (error instanceof BulkShiftBuildError) {
        return jsonError("シフトの入力値が不正です", 400, {
          index: error.index,
          date: error.date,
          detail: error.message,
        });
      }

      throw error;
    }

    const createdShifts = await createShiftsInTransaction(builtItems);
    const createdShiftIds = createdShifts.map((shift) => shift.id);

    const latest =
      createdShiftIds.length > 0
        ? await prisma.shift.findMany({
            where: {
              id: {
                in: createdShiftIds,
              },
            },
            include: {
              lessonRange: true,
              workplace: {
                select: {
                  id: true,
                  name: true,
                  color: true,
                  type: true,
                },
              },
            },
            orderBy: [{ date: "asc" }, { startTime: "asc" }],
          })
        : [];

    const sync = scheduleCalendarSync(async () => {
      try {
        const syncResults = await syncShiftsAfterBulkCreate(
          createdShiftIds,
          current.user.id,
        );
        const syncedCount = syncResults.filter((result) => result.ok).length;
        const failedCount = syncResults.length - syncedCount;

        console.info("POST /api/shifts/bulk background sync completed", {
          userId: current.user.id,
          total: syncResults.length,
          synced: syncedCount,
          failed: failedCount,
        });
      } catch (error) {
        console.error("POST /api/shifts/bulk background sync failed", {
          userId: current.user.id,
          shiftCount: createdShiftIds.length,
          error,
        });
      }
    });

    const paymentMonthKeys = resolveAffectedPaymentMonthKeys(
      builtItems.map((built) => ({
        date: built.shiftData.date,
        payrollCycle: workplaceResult.workplace,
      })),
    );

    revalidateShiftDomainTags({
      userId: current.user.id,
      workplaceId: body.data.workplaceId,
      ...(paymentMonthKeys ? { paymentMonthKeys } : {}),
    });

    return jsonNoStore(
      {
        data: latest,
        summary: {
          total: createdShiftIds.length,
          synced: 0,
          failed: 0,
          pending: sync.pending ? createdShiftIds.length : 0,
        },
        sync: createdShiftIds.length > 0 ? sync : null,
      },
      { status: 201 },
    );
  } catch (error) {
    console.error("POST /api/shifts/bulk failed", error);
    return jsonError("シフト一括登録に失敗しました", 500);
  }
}
