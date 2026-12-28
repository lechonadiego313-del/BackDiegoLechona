BEGIN;
CREATE TABLE IF NOT EXISTS payroll_biometric_templates (
  id UUID PRIMARY KEY, "employeeId" UUID NOT NULL REFERENCES payroll_employees(id) ON DELETE RESTRICT,
  "encryptedTemplate" BYTEA NOT NULL, iv BYTEA NOT NULL, "authTag" BYTEA NOT NULL,
  algorithm VARCHAR(60) NOT NULL, "keyVersion" VARCHAR(30) NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE, "consentAt" TIMESTAMPTZ NOT NULL,
  "consentTextVersion" VARCHAR(20) NOT NULL, "createdBy" UUID NOT NULL REFERENCES users(id),
  "retiredBy" UUID REFERENCES users(id), "retiredAt" TIMESTAMPTZ, "retireReason" VARCHAR(500),
  "createdAt" TIMESTAMPTZ NOT NULL, "updatedAt" TIMESTAMPTZ NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS payroll_biometric_one_active ON payroll_biometric_templates("employeeId") WHERE active;
CREATE TABLE IF NOT EXISTS payroll_biometric_audit (
  id UUID PRIMARY KEY, action VARCHAR(40) NOT NULL, "employeeId" UUID REFERENCES payroll_employees(id) ON DELETE RESTRICT,
  "templateId" UUID, "markId" UUID, "actorId" UUID NOT NULL REFERENCES users(id), reason VARCHAR(500),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb, "createdAt" TIMESTAMPTZ NOT NULL, "updatedAt" TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS payroll_biometric_audit_employee_time ON payroll_biometric_audit("employeeId", "createdAt" DESC);
ALTER TABLE attendance_marks ADD COLUMN IF NOT EXISTS method VARCHAR(20) NOT NULL DEFAULT 'legacy';
ALTER TABLE attendance_marks ADD COLUMN IF NOT EXISTS "manualReason" VARCHAR(500);
ALTER TABLE attendance_marks ADD COLUMN IF NOT EXISTS "recognitionScore" DECIMAL(7,6);
DO $$ BEGIN
  ALTER TABLE attendance_marks ADD CONSTRAINT attendance_manual_reason_required_v2
    CHECK (method <> 'manual' OR (manual AND "createdBy" IS NOT NULL AND "manualReason" IS NOT NULL AND length(trim("manualReason")) >= 5)) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
COMMIT;
