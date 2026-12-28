import crypto from "node:crypto";

export const BIOMETRIC_ALGORITHM = "opencv-sface-2021dec-server-v1";
export const TEMPLATE_LENGTH = 128;

export function parseTemplate(value) {
  if (!Array.isArray(value) || value.length !== TEMPLATE_LENGTH) return null;
  const numbers = value.map(Number);
  if (numbers.some((item) => !Number.isFinite(item) || Math.abs(item) > 10)) return null;
  const norm = Math.hypot(...numbers);
  if (norm < 0.5 || norm > 1.5) return null;
  return numbers.map((item) => item / norm);
}

function encryptionKey() {
  const encoded = process.env.BIOMETRIC_ENCRYPTION_KEY || "";
  let key;
  try { key = Buffer.from(encoded, "base64"); } catch { key = Buffer.alloc(0); }
  if (key.length !== 32) throw Object.assign(new Error("Falta una clave biométrica válida."), { status: 503, publicMessage: "El servicio biométrico no está configurado." });
  return key;
}

export function encryptTemplate(template) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(template), "utf8"), cipher.final()]);
  return { encrypted, iv, authTag: cipher.getAuthTag() };
}

export function decryptTemplate(row) {
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), row.iv);
  decipher.setAuthTag(row.authTag);
  return JSON.parse(Buffer.concat([decipher.update(row.encryptedTemplate), decipher.final()]).toString("utf8"));
}

export function validateConsent(body) {
  return body?.consent === true && typeof body.consentTextVersion === "string" && /^v\d{4}-\d{2}$/.test(body.consentTextVersion);
}

export function manualReason(value) {
  const reason = String(value || "").trim();
  return reason.length >= 5 && reason.length <= 500 ? reason : "";
}
