import { cache } from "react";
import { cacheLife, cacheTag } from "next/cache";
import { parseDateOnly } from "@/lib/api/date-time";
import { userShiftsTag, userWorkplacesTag } from "@/lib/cache/tags";
import { isLocalDevelopmentEnabled } from "@/lib/dev-mode";
import { type Prisma } from "@/lib/generated/prisma/client";
import { calculateWorkedMinutes } from "@/lib/payroll/estimate";
import {
  calculateShiftPayrollResultByRule,
  findApplicablePayrollRule,
  groupPayrollRulesByWorkplace,
} from "@/lib/payroll/summarizeByPeriod";
import {
  buildPayrollRuleWhereForDateRange,
  resolvePayrollRuleDateRange,
} from "@/lib/payroll/rule-query";
import { createRequestTiming } from "@/lib/perf/request-timing";
import { prisma } from "@/lib/prisma";

type ShiftWithRelations = Prisma.ShiftGetPayload<{
  include: {
    lessonRange: true;
    workplace: {
      select: {
        id: true;
        name: true;
        color: true;
        type: true;
      };
    };
  };
}>;

type MonthShiftQueryParams = {
  userId: string;
  startDate: string;
  endDate: string;
  includeEstimate: boolean;
  workplaceIds?: string[];
};

type MonthShiftDto = {
  id: string;
  workplaceId: string;
  date: string;
  startTime: string;
  endTime: string;
  breakMinutes: number;
  isConfirmed: boolean;
  transportationAllowance: number;
  shiftType: "NORMAL" | "LESSON";
  comment: string | null;
  googleSyncStatus: "PENDING" | "SUCCESS" | "FAILED" | "DISABLED";
  googleSyncError: string | null;
  googleSyncedAt: string | null;
  workedMinutes: number;
  estimatedPay: number | null;
  workplace: {
    id: string;
    name: string;
    color: string;
    type: "GENERAL" | "CRAM_SCHOOL";
  };
  lessonRange: {
    id: string;
    shiftId: string;
    timetableSetId: string;
    startPeriod: number;
    endPeriod: number;
  } | null;
};

function toMonthShiftDto(
  shift: ShiftWithRelations,
  estimatedPay: number | null,
): MonthShiftDto {
  const normalizedShiftType =
    shift.shiftType === "LESSON" ? "LESSON" : "NORMAL";
  const workedMinutes = calculateWorkedMinutes({
    date: shift.date,
    startTime: shift.startTime,
    endTime: shift.endTime,
    breakMinutes: shift.breakMinutes,
    shiftType: normalizedShiftType,
    lessonRange: shift.lessonRange
      ? {
          timetableSetId:
            (
              shift.lessonRange as {
                timetableSetId?: string;
              }
            ).timetableSetId ?? "",
          startPeriod: shift.lessonRange.startPeriod,
          endPeriod: shift.lessonRange.endPeriod,
        }
      : null,
  });

  return {
    id: shift.id,
    workplaceId: shift.workplaceId,
    date: shift.date.toISOString(),
    startTime: shift.startTime.toISOString(),
    endTime: shift.endTime.toISOString(),
    breakMinutes: shift.breakMinutes,
    isConfirmed: shift.isConfirmed,
    transportationAllowance: shift.transportationAllowance,
    shiftType: normalizedShiftType,
    comment: shift.comment,
    googleSyncStatus: isLocalDevelopmentEnabled()
      ? "DISABLED"
      : shift.googleSyncStatus === "SUCCESS" ||
          shift.googleSyncStatus === "FAILED"
        ? shift.googleSyncStatus
        : "PENDING",
    googleSyncError: shift.googleSyncError,
    googleSyncedAt: shift.googleSyncedAt?.toISOString() ?? null,
    workedMinutes,
    estimatedPay,
    workplace: {
      id: shift.workplace.id,
      name: shift.workplace.name,
      color: shift.workplace.color,
      type: shift.workplace.type,
    },
    lessonRange: shift.lessonRange
      ? {
          id: shift.lessonRange.id,
          shiftId: shift.lessonRange.shiftId,
          timetableSetId:
            (
              shift.lessonRange as {
                timetableSetId?: string;
              }
            ).timetableSetId ?? "",
          startPeriod: shift.lessonRange.startPeriod,
          endPeriod: shift.lessonRange.endPeriod,
        }
      : null,
  };
}

export async function getMonthShifts(
  params: MonthShiftQueryParams,
): Promise<MonthShiftDto[]> {
  const normalizedWorkplaceIds = params.workplaceIds
    ? Array.from(new Set(params.workplaceIds))
    : null;

  if (normalizedWorkplaceIds && normalizedWorkplaceIds.length === 0) {
    return [];
  }

  return loadCachedMonthShifts(
    params.userId,
    params.startDate,
    params.endDate,
    params.includeEstimate,
    normalizedWorkplaceIds?.join(",") ?? "",
  );
}

export async function getMonthShiftsDirect(
  params: MonthShiftQueryParams,
): Promise<MonthShiftDto[]> {
  const normalizedWorkplaceIds = params.workplaceIds
    ? Array.from(new Set(params.workplaceIds))
    : null;

  if (normalizedWorkplaceIds && normalizedWorkplaceIds.length === 0) {
    return [];
  }

  return loadMonthShiftsFromDatabase(
    params.userId,
    params.startDate,
    params.endDate,
    params.includeEstimate,
    normalizedWorkplaceIds,
  );
}

const loadCachedMonthShifts = cache(
  async (
    userId: string,
    startDate: string,
    endDate: string,
    includeEstimate: boolean,
    workplaceIdsSignature: string,
  ): Promise<MonthShiftDto[]> =>
    loadCachedMonthShiftsEntry(
      userId,
      startDate,
      endDate,
      includeEstimate,
      workplaceIdsSignature,
    ),
);

async function loadCachedMonthShiftsEntry(
  userId: string,
  startDate: string,
  endDate: string,
  includeEstimate: boolean,
  workplaceIdsSignature: string,
): Promise<MonthShiftDto[]> {
  "use cache";

  cacheLife("minutes");
  cacheTag(userShiftsTag(userId));
  cacheTag(userWorkplacesTag(userId));

  const workplaceIds =
    workplaceIdsSignature.length > 0 ? workplaceIdsSignature.split(",") : null;
  return loadMonthShiftsFromDatabase(
    userId,
    startDate,
    endDate,
    includeEstimate,
    workplaceIds,
  );
}

async function loadMonthShiftsFromDatabase(
  userId: string,
  startDate: string,
  endDate: string,
  includeEstimate: boolean,
  workplaceIds: string[] | null,
): Promise<MonthShiftDto[]> {
  const timing = createRequestTiming("shifts:getMonthShifts");

  try {
    const shifts = await timing.measure("dbRead", () =>
      prisma.shift.findMany({
        where: {
          workplace: { userId },
          ...(workplaceIds
            ? {
                workplaceId: {
                  in: workplaceIds,
                },
              }
            : {}),
          date: {
            gte: parseDateOnly(startDate),
            lte: parseDateOnly(endDate),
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
        orderBy: [{ date: "desc" }, { startTime: "desc" }],
      }),
    );

    if (shifts.length === 0) {
      return [];
    }

    if (!includeEstimate) {
      return timing.measure("dtoBuild", () =>
        shifts.map((shift) => toMonthShiftDto(shift, null)),
      );
    }

    const relatedWorkplaceIds = Array.from(
      new Set(shifts.map((shift) => shift.workplaceId)),
    );
    const payrollRuleDateRange = resolvePayrollRuleDateRange(shifts);
    if (!payrollRuleDateRange || relatedWorkplaceIds.length === 0) {
      return timing.measure("dtoBuild", () =>
        shifts.map((shift) => toMonthShiftDto(shift, null)),
      );
    }

    const payrollRules = await timing.measure("rulesRead", () =>
      prisma.payrollRule.findMany({
        where: buildPayrollRuleWhereForDateRange(
          relatedWorkplaceIds,
          payrollRuleDateRange,
        ),
        orderBy: [{ workplaceId: "asc" }, { startDate: "desc" }],
      }),
    );
    const rulesByWorkplace = groupPayrollRulesByWorkplace(payrollRules);

    const estimatedPayByShiftId = await timing.measure("estimateCalc", () => {
      const result = new Map<string, number | null>();

      for (const shift of shifts) {
        const selectedRule = findApplicablePayrollRule(
          rulesByWorkplace,
          shift.workplaceId,
          shift.date,
        );
        result.set(
          shift.id,
          selectedRule
            ? calculateShiftPayrollResultByRule(
                shift,
                selectedRule,
                shift.workplace.type,
              ).totalWage
            : null,
        );
      }

      return result;
    });

    return timing.measure("dtoBuild", () =>
      shifts.map((shift) =>
        toMonthShiftDto(shift, estimatedPayByShiftId.get(shift.id) ?? null),
      ),
    );
  } finally {
    timing.flushLog();
  }
}
