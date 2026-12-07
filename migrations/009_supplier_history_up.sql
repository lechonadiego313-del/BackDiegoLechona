CREATE TABLE IF NOT EXISTS supplier_documents (
  id UUID PRIMARY KEY, "supplierId" UUID NOT NULL REFERENCES master_items(id) ON DELETE RESTRICT,
  type VARCHAR(80) NOT NULL, "fileName" VARCHAR(255) NOT NULL, "mimeType" VARCHAR(120) NOT NULL,
  data TEXT NOT NULL, "validUntil" DATE, notes VARCHAR(500) NOT NULL DEFAULT '', "createdBy" UUID NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL, "updatedAt" TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS supplier_documents_supplier_type ON supplier_documents("supplierId", type);
CREATE TABLE IF NOT EXISTS supplier_events (
  id UUID PRIMARY KEY, "supplierId" UUID NOT NULL REFERENCES master_items(id) ON DELETE RESTRICT,
  kind VARCHAR(40) NOT NULL, date DATE NOT NULL, description TEXT NOT NULL, "scheduleId" VARCHAR(80),
  snapshot JSONB NOT NULL DEFAULT '{}'::jsonb, "createdBy" UUID NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL, "updatedAt" TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS supplier_events_supplier_date ON supplier_events("supplierId", date);
