BEGIN;

INSERT INTO "User" ("id", "email", "name", "updatedAt")
VALUES ('shifta-local-developer', 'developer@shifta.invalid', '開発ユーザー', CURRENT_TIMESTAMP)
ON CONFLICT ("email") DO NOTHING;

INSERT INTO "Workplace" ("id", "userId", "name", "type", "color")
SELECT 'shifta-local-workplace', "id", 'サンプル勤務先', 'GENERAL', '#2563eb'
FROM "User" WHERE "email" = 'developer@shifta.invalid'
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "PayrollRule" ("id", "workplaceId", "startDate", "baseHourlyWage", "dailyOvertimeThreshold", "holidayType")
SELECT 'shifta-local-payroll-rule', "id", DATE '2020-01-01', 1200, 8, 'NONE'
FROM "Workplace"
WHERE "id" = 'shifta-local-workplace'
  AND NOT EXISTS (SELECT 1 FROM "PayrollRule" WHERE "workplaceId" = 'shifta-local-workplace')
ON CONFLICT ("id") DO NOTHING;

COMMIT;
