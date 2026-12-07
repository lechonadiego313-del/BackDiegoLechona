import { recordDateMatchesMonth } from "./domain.js";

export const SUPPLIER_DOCUMENT_TYPES = new Set(["RUT", "Cámara de comercio", "Notificación sanitaria", "Ficha técnica", "Documento de producto", "Otro"]);
export const SUPPLIER_EVENT_KINDS = new Set(["Inspección", "Evaluación", "Novedad"]);

export function validateSupplierDocument(body) {
  const type = String(body?.type || "").trim();
  const fileName = String(body?.fileName || "").trim().slice(0, 255);
  const mimeType = String(body?.mimeType || "application/octet-stream").trim().slice(0, 120);
  const data = String(body?.data || "");
  const validUntil = body?.validUntil || null;
  const notes = String(body?.notes || "").trim().slice(0, 500);
  if (!SUPPLIER_DOCUMENT_TYPES.has(type)) return { error: "Selecciona un tipo de documento válido." };
  if (!fileName || !data.startsWith("data:") || data.length > 2_100_000) return { error: "Adjunta un archivo válido de máximo 1,5 MB." };
  if (validUntil && !recordDateMatchesMonth(validUntil, String(validUntil).slice(0, 7))) return { error: "La vigencia no es válida." };
  return { value: { type, fileName, mimeType, data, validUntil, notes } };
}

export function validateSupplierEvent(body) {
  const kind = String(body?.kind || ""), date = String(body?.date || ""), description = String(body?.description || "").trim();
  const scheduleId = body?.scheduleId ? String(body.scheduleId) : null;
  if (!SUPPLIER_EVENT_KINDS.has(kind) || !recordDateMatchesMonth(date, date.slice(0, 7)) || !description) return { error: "Completa tipo, fecha y descripción del historial." };
  return { value: { kind, date, description, scheduleId } };
}
