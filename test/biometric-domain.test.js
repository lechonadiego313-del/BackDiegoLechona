import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { decryptTemplate, encryptTemplate, manualReason, parseTemplate, validateConsent } from "../src/biometric-domain.js";

test("accepts only normalized 128-value fictitious templates", () => {
  const vector = Array(128).fill(0); vector[0] = 1;
  assert.equal(parseTemplate(vector)?.length, 128);
  assert.equal(parseTemplate([1, 2]), null);
  assert.equal(parseTemplate(Array(128).fill(Number.NaN)), null);
});

test("encrypts templates with authenticated random AES-GCM payloads", () => {
  const previous = process.env.BIOMETRIC_ENCRYPTION_KEY;
  process.env.BIOMETRIC_ENCRYPTION_KEY = crypto.randomBytes(32).toString("base64");
  const vector = Array(128).fill(0); vector[7] = 1;
  const first = encryptTemplate(vector), second = encryptTemplate(vector);
  assert.notDeepEqual(first.encrypted, Buffer.from(JSON.stringify(vector)));
  assert.notDeepEqual(first.iv, second.iv);
  assert.deepEqual(decryptTemplate({ ...first, encryptedTemplate: first.encrypted }), vector);
  if (previous === undefined) delete process.env.BIOMETRIC_ENCRYPTION_KEY; else process.env.BIOMETRIC_ENCRYPTION_KEY = previous;
});

test("validates consent metadata and manual reasons", () => {
  assert.equal(validateConsent({ consent: true, consentTextVersion: "v2026-12" }), true);
  assert.equal(validateConsent({ consent: false, consentTextVersion: "v2026-12" }), false);
  assert.equal(manualReason(" falla de cámara "), "falla de cámara");
  assert.equal(manualReason("no"), "");
});
