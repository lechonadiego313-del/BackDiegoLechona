import assert from "node:assert/strict";
import test from "node:test";
import { canManageSavedData, effectivePermissions } from "../src/module-access.js";
import { validateSupplierDocument, validateSupplierEvent } from "../src/supplier-domain.js";

test("Calidad keeps assigned access but cannot administer saved data", () => {
  const accessGroup = { moduleIds: ["agua", "plag", "mae"] };
  assert.deepEqual(effectivePermissions({ role: "quality", accessGroup }).moduleIds, ["agua", "plag", "mae"]);
  assert.equal(canManageSavedData({ role: "quality" }), false);
  assert.equal(canManageSavedData({ role: "user" }), false);
  assert.equal(canManageSavedData({ role: "user_admin" }), true);
  assert.equal(canManageSavedData({ role: "super" }), true);
});

test("supplier files preserve type, file and optional validity", () => {
  const parsed = validateSupplierDocument({ type: "RUT", fileName: "rut.pdf", mimeType: "application/pdf", data: "data:application/pdf;base64,AAAA", validUntil: "2027-01-31", notes: "Versión anual" });
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.value.fileName, "rut.pdf");
  assert.ok(validateSupplierDocument({ type: "RUT", fileName: "rut.pdf", data: "not-data" }).error);
  assert.ok(validateSupplierDocument({ type: "Desconocido", fileName: "x.pdf", data: "data:x" }).error);
});

test("supplier inspection, evaluation and novelty history validates dates and descriptions", () => {
  for (const kind of ["Inspección", "Evaluación", "Novedad"]) assert.equal(validateSupplierEvent({ kind, date: "2026-12-06", description: "Registro verificable" }).error, undefined);
  assert.ok(validateSupplierEvent({ kind: "Evaluación", date: "2026-02-30", description: "x" }).error);
  assert.ok(validateSupplierEvent({ kind: "Novedad", date: "2026-12-06", description: "" }).error);
});
