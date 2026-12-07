CREATE TABLE IF NOT EXISTS record_attachments (
  id UUID PRIMARY KEY,
  "recordId" VARCHAR(80) NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  mime VARCHAR(120) NOT NULL,
  data TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL,
  "updatedAt" TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS record_attachments_record ON record_attachments("recordId");
