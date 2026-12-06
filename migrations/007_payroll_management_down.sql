BEGIN;

DROP TABLE IF EXISTS "payroll_movements";
DROP INDEX IF EXISTS "payroll_employees_master_item";
ALTER TABLE "payroll_employees" DROP COLUMN IF EXISTS "masterItemId";

COMMIT;
