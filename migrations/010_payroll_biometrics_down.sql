BEGIN;
ALTER TABLE attendance_marks DROP CONSTRAINT IF EXISTS attendance_manual_reason_required;
ALTER TABLE attendance_marks DROP CONSTRAINT IF EXISTS attendance_manual_reason_required_v2;
ALTER TABLE attendance_marks DROP COLUMN IF EXISTS "recognitionScore";
ALTER TABLE attendance_marks DROP COLUMN IF EXISTS "manualReason";
ALTER TABLE attendance_marks DROP COLUMN IF EXISTS method;
DROP TABLE IF EXISTS payroll_biometric_audit;
DROP TABLE IF EXISTS payroll_biometric_templates;
COMMIT;
-- ADVERTENCIA: esta reversión elimina definitivamente plantillas cifradas y su auditoría.
