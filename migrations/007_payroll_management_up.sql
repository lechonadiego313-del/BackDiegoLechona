BEGIN;

ALTER TABLE "payroll_employees" ADD COLUMN IF NOT EXISTS "masterItemId" UUID REFERENCES "master_items" ("id") ON DELETE RESTRICT;
CREATE UNIQUE INDEX IF NOT EXISTS "payroll_employees_master_item" ON "payroll_employees" ("masterItemId");

CREATE TABLE IF NOT EXISTS "payroll_movements" (
  "id" UUID PRIMARY KEY,
  "employeeId" UUID NOT NULL REFERENCES "payroll_employees" ("id") ON DELETE RESTRICT,
  "kind" VARCHAR(24) NOT NULL,
  "startDate" DATE NOT NULL,
  "endDate" DATE NOT NULL,
  "appliedOn" DATE,
  "amount" NUMERIC(14,2) NOT NULL DEFAULT 0,
  "contributionAdjustment" NUMERIC(14,2) NOT NULL DEFAULT 0,
  "description" VARCHAR(500) NOT NULL,
  "reference" VARCHAR(120) NOT NULL DEFAULT '',
  "createdBy" UUID NOT NULL,
  "updatedBy" UUID NOT NULL,
  "voidedAt" TIMESTAMPTZ,
  "voidReason" VARCHAR(500),
  "createdAt" TIMESTAMPTZ NOT NULL,
  "updatedAt" TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS "payroll_movements_applied_on" ON "payroll_movements" ("appliedOn", "employeeId") WHERE "voidedAt" IS NULL;
CREATE INDEX IF NOT EXISTS "payroll_movements_dates" ON "payroll_movements" ("startDate", "endDate");

COMMIT;
