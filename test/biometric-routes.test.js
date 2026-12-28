import test from "node:test";
import assert from "node:assert/strict";
import { faceInference } from "../src/face-inference.js";
import { BIOMETRIC_ALGORITHM } from "../src/biometric-domain.js";

process.env.DATABASE_URL = "postgres://fictional:fictional@localhost:5432/fictional";
const { default: router } = await import("../src/payroll-routes.js");
const { AttendanceMark, BiometricAudit, BiometricTemplate, PayrollEmployee, sequelize } = await import("../src/database.js");
const employee = { id: "00000000-0000-0000-0000-000000000002", active: true, name: "Persona ficticia" };
const tx = { LOCK: { UPDATE: "UPDATE" } };

async function invoke(method, path, body, params = {}) {
  const route = router.stack.find((layer) => layer.route?.path === path && layer.route.methods[method]);
  const res = {
    status(code) { this.code = code; return this; },
    json(payload) { this.headersSent = true; this.payload = payload; return this; },
    end() { this.headersSent = true; return this; },
  };
  await route.route.stack.at(-1).handle({ body, params, user: { id: "actor-ficticio" } }, res, (error) => { throw error; });
  return res;
}

test("reader and enrollment permissions remain separate and the browser cannot download templates", () => {
  const middleware = (path) => router.stack.find((layer) => !layer.route && layer.regexp.test(path)).handle;
  const layers = (path) => router.stack.filter((layer) => !layer.route && layer.regexp.test(path));
  const admin = layers("/payroll/biometrics").at(-1).handle;
  const reader = layers("/payroll/biometric-reader/mark").at(-1).handle;
  const req = { payrollSectionIds: new Set(["mark"]) };
  let status;
  const res = { status(code) { status = code; return this; }, json() {} };
  assert.ok(middleware("/payroll/biometrics"));
  reader(req, res, () => { status = 200; });
  assert.equal(status, 200);
  admin(req, res, () => assert.fail("Unauthorized enrollment"));
  assert.equal(status, 403);
  assert.ok(!router.stack.some((layer) => layer.route?.path === "/payroll/biometric-reader/templates"));
});

test("routes reject a client score and enrollment without consent", async () => {
  await assert.rejects(invoke("post", "/payroll/biometric-reader/mark", { employeeId: employee.id, score: 1, type: "E" }), { status: 400 });
  const res = await invoke("put", "/payroll/biometrics/:employeeId", {
    images: ["AAA=", "AAE=", "AAI="], identityVerification: "Identidad ficticia comprobada",
  }, { employeeId: employee.id });
  assert.equal(res.code, 400);
});

test("checking for an empty camera frame does not create a mark", async (t) => {
  const infer = t.mock.method(faceInference, "extractTemplate", async (image, options) => {
    assert.equal(image, "AAA=");
    assert.deepEqual(options, { presenceOnly: true });
    return false;
  });
  const write = t.mock.method(AttendanceMark, "create", async () => assert.fail("Unexpected mark"));
  const response = await invoke("post", "/payroll/biometric-reader/mark", { image: "AAA=", presenceOnly: true });
  assert.deepEqual(response.payload, { present: false });
  assert.equal(infer.mock.callCount(), 1);
  assert.equal(write.mock.callCount(), 0);
});

test("enrollment encrypts fictitious samples and facial marks use the server match", async (t) => {
  const originalKey = process.env.BIOMETRIC_ENCRYPTION_KEY;
  process.env.BIOMETRIC_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  t.after(() => {
    if (originalKey === undefined) delete process.env.BIOMETRIC_ENCRYPTION_KEY;
    else process.env.BIOMETRIC_ENCRYPTION_KEY = originalKey;
  });
  const vector = Array.from({ length: 128 }, (_, i) => Number(i === 0));
  const infer = t.mock.method(faceInference, "extractTemplate", async () => vector);
  t.mock.method(sequelize, "transaction", async (operation) => operation(tx));
  t.mock.method(PayrollEmployee, "findByPk", async () => employee);
  let saved;
  const actions = [];
  t.mock.method(BiometricTemplate, "findOne", async () => saved);
  t.mock.method(BiometricTemplate, "findAll", async () => [saved]);
  t.mock.method(BiometricTemplate, "create", async (values, options) => {
    assert.equal(options.transaction, tx);
    assert.equal(values.algorithm, BIOMETRIC_ALGORITHM);
    assert.ok(Buffer.isBuffer(values.encryptedTemplate));
    assert.notEqual(values.encryptedTemplate.toString(), JSON.stringify(vector));
    saved = { ...values, id: "template-ficticia", employee };
    return saved;
  });
  t.mock.method(AttendanceMark, "findAll", async () => []);
  t.mock.method(AttendanceMark, "create", async (values) => ({ ...values, id: "marcacion-ficticia" }));
  t.mock.method(BiometricAudit, "create", async (values, options) => {
    assert.equal(options.transaction, tx);
    actions.push(values.action);
  });
  const enrolled = await invoke("put", "/payroll/biometrics/:employeeId", {
    images: ["AAA=", "AAE=", "AAI="], consent: true, consentTextVersion: "v2026-12",
    identityVerification: "Identidad ficticia comprobada",
  }, { employeeId: employee.id });
  assert.equal(enrolled.code, 201);
  assert.ok(!Object.hasOwn(enrolled.payload, "encryptedTemplate"));
  const marked = await invoke("post", "/payroll/biometric-reader/mark", {
    type: "E", image: "AAA=", employeeId: "identidad-ignorada", score: 0,
  });
  assert.equal(marked.code, 201);
  assert.equal(marked.payload.mark.employeeId, employee.id);
  assert.deepEqual(actions, ["TEMPLATE_ENROLLED", "FACIAL_MARK"]);
  const stillPresent = await invoke("post", "/payroll/biometric-reader/mark", {
    image: "AAA=", previousEmployeeId: employee.id,
  });
  assert.deepEqual(stillPresent.payload, { sameEmployee: true });
  assert.deepEqual(actions, ["TEMPLATE_ENROLLED", "FACIAL_MARK"]);
  infer.mock.mockImplementation(async () => Array.from({ length: 128 }, (_, i) => Number(i === 1)));
  assert.equal((await invoke("post", "/payroll/biometric-reader/mark", { type: "E", image: "AAA=" })).code, 422);
});

test("attendance assigns entry and exit automatically, blocks duplicates and audits manual corrections", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-28T17:00:00-05:00") });
  const audit = [];
  const mark = {
    id: "00000000-0000-0000-0000-000000000003",
    employeeId: employee.id, type: "E", markedAt: new Date(),
    destroy(options) { assert.equal(options.transaction, tx); },
  };
  t.mock.method(sequelize, "transaction", async (operation) => operation(tx));
  t.mock.method(PayrollEmployee, "findOne", async () => employee);
  t.mock.method(PayrollEmployee, "findByPk", async () => employee);
  const findAll = t.mock.method(AttendanceMark, "findAll", async () => []);
  t.mock.method(AttendanceMark, "findByPk", async () => mark);
  t.mock.method(AttendanceMark, "create", async (values, options) => {
    assert.equal(options.transaction, tx);
    return { ...mark, ...values };
  });
  t.mock.method(BiometricAudit, "create", async (values, options) => {
    assert.equal(options.transaction, tx);
    audit.push(values);
  });
  assert.equal((await invoke("post", "/payroll/mark", { type: "EA" })).payload.mark.type, "E");
  findAll.mock.mockImplementation(async () => [{ ...mark, markedAt: new Date("2026-12-28T08:00:00-05:00") }]);
  assert.equal((await invoke("post", "/payroll/mark", {})).payload.mark.type, "S");
  findAll.mock.mockImplementation(async () => [mark]);
  assert.equal((await invoke("post", "/payroll/mark", { type: "E", confirmWarning: true })).payload.code, "DUPLICATE_MARK");
  assert.equal((await invoke("post", "/payroll/attendance", { employeeId: employee.id, markedAt: "2026-12-28T08:00", reason: "Cámara no disponible" })).code, 201);
  assert.equal((await invoke("delete", "/payroll/attendance/:id", { reason: "Registro equivocado" }, { id: mark.id })).code, 204);
  assert.deepEqual(audit.map((entry) => entry.action), ["MANUAL_MARK", "MARK_DELETED"]);
});
