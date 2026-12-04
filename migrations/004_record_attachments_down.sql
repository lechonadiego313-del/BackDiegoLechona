ALTER TABLE records
  DROP COLUMN IF EXISTS "attachmentData",
  DROP COLUMN IF EXISTS "attachmentMime",
  DROP COLUMN IF EXISTS "attachmentName";
