import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { extractTemplate, nearestTemplate } from "../src/face-inference.js";

const migration = (file) => readFile(new URL(`../migrations/${file}`, import.meta.url), "utf8");

test("010 applies twice, validates new manual marks and rolls back without losing legacy rows", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("CREATE TABLE users (id uuid PRIMARY KEY)");
  await db.exec(await migration("005_payroll_up.sql"));
  const user = "00000000-0000-0000-0000-000000000001";
  const employee = "00000000-0000-0000-0000-000000000002";
  const mark = "00000000-0000-0000-0000-000000000003";
  await db.query("INSERT INTO users VALUES ($1)", [user]);
  await db.query('INSERT INTO payroll_employees (id, document, name, salary, "createdAt", "updatedAt") VALUES ($1, $2, $3, 1, now(), now())', [employee, "FICTICIO", "Persona de prueba"]);
  await db.query('INSERT INTO attendance_marks VALUES ($1, $2, \'E\', now(), true, $3, now(), now())', [mark, employee, user]);
  const up = await migration("010_payroll_biometrics_up.sql");
  await db.exec(up);
  await db.exec(up);
  const { rows } = await db.query("SELECT id, method FROM attendance_marks");
  assert.deepEqual(rows, [{ id: mark, method: "legacy" }]);
  await assert.rejects(db.query("UPDATE attendance_marks SET method = 'manual'"), { code: "23514" });
  await db.query('UPDATE attendance_marks SET method = \'manual\', "manualReason" = \'Prueba ficticia\'');
  const indexes = await db.query("SELECT indexname FROM pg_indexes WHERE indexname = 'payroll_biometric_one_active'");
  assert.equal(indexes.rows.length, 1);
  const down = await migration("010_payroll_biometrics_down.sql");
  await db.exec(down);
  await db.exec(down);
  assert.deepEqual((await db.query("SELECT id FROM attendance_marks")).rows, [{ id: mark }]);
  assert.equal((await db.query("SELECT to_regclass('payroll_biometric_templates') AS name")).rows[0].name, null);
});

test("server matching rejects unrelated and ambiguous fictitious probes", async () => {
  assert.equal(nearestTemplate([1, 0], [{ id: "a", vector: [0, 1] }]), null);
  assert.equal(nearestTemplate([1, 0], [{ id: "a", vector: [1, 0] }, { id: "b", vector: [1, 0] }]), null);
  assert.equal(nearestTemplate([1, 0], [{ id: "a", vector: [1, 0] }]).id, "a");
  await assert.rejects(extractTemplate({ score: 1 }), { status: 400 });
});
