import { Router } from "express";
import { Op } from "sequelize";
import { denyModule, requireModuleAccess, requirePayrollSection } from "./auth.js";
import { AppSetting, AttendanceMark, BiometricAudit, BiometricTemplate, LaborLetter, MasterItem, PayrollDeduction, PayrollEmployee, PayrollMovement, sequelize } from "./database.js";
import { BIOMETRIC_ALGORITHM, decryptTemplate, encryptTemplate, manualReason, parseTemplate, validateConsent } from "./biometric-domain.js";
import { DEFAULT_PAYROLL_SETTINGS, expectedNextMark, isPayrollDate, MARK_TYPES, payrollDay } from "./payroll-domain.js";
import { MOVEMENT_KINDS, validateMovement } from "./payroll-movement-domain.js";
import { markRange, payrollCalculation, payrollMarks, payrollMovements, payrollSettings, personIdValid, readPayrollPeriod } from "./payroll-queries.js";
import { payrollReport, REPORT_SECTIONS } from "./payroll-reporting.js";
import { personnelDirectory } from "./personnel-directory.js";

const router = Router(); const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
router.use("/payroll", requireModuleAccess("payroll"));
router.use("/payroll/mark", requirePayrollSection("mark"));
router.use("/payroll/biometric-reader", requirePayrollSection("mark"));
router.use("/payroll/biometrics", requirePayrollSection("biometric-admin"));
router.use("/payroll/attendance", requirePayrollSection("attendance"));
router.use("/payroll/employees", requirePayrollSection("people"));
router.use("/payroll/deductions", requirePayrollSection("deductions"));
router.use("/payroll/calculate", requirePayrollSection("calculate"));
router.use("/payroll/letters", requirePayrollSection("letters"));
router.use("/payroll/settings", requirePayrollSection("settings"));
router.use("/payroll/reports", requirePayrollSection("reports"));
const manageMasterPersonnel = requireModuleAccess("mae");
const plain = (row) => row?.get ? row.get({ plain: true }) : row;
function employeeInput(body) {
  const document = String(body.document || "").trim(), name = String(body.name || "").trim(), salary = Number(body.salary);
  if (!document || !name || document.length > 30 || name.length > 160) return { error: "Ingresa un nombre y una cédula válidos." };
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(String(body.salary ?? "").trim()) || salary <= 0) {
    return { error: "El sueldo debe ser mayor que cero y tener hasta dos decimales." };
  }
  const shiftStart = String(body.shiftStart || "").trim(); if (shiftStart && !/^([01]\d|2[0-3]):[0-5]\d$/.test(shiftStart)) return { error: "La hora de turno no es válida." };
  if (body.hireDate && !isPayrollDate(body.hireDate)) return { error: "La fecha de ingreso no es válida." };
  return { value: { document: document.slice(0, 30), name: name.slice(0, 160), phone: String(body.phone || "").trim().slice(0, 30), position: String(body.position || "").trim().slice(0, 120), hireDate: body.hireDate || null, shiftStart, salary, transportAllowance: body.transportAllowance !== false, active: body.active !== false } };
}
const historyEntry = (text, user) => ({ at: new Date().toISOString(), text, by: user.name || user.username });
const biometricAudit = (action, req, values = {}, options = {}) => BiometricAudit.create({ action, actorId: req.user.id, ...values }, options);

async function createRealtimeMark(req, res, employee, method, recognitionScore = null) {
  if (!employee) return res.status(404).json({ error: "Empleado no registrado." });
  if (!employee.active) return res.status(409).json({ error: "Empleado inactivo." });
  const type = String(req.body.type || "");
  if (!MARK_TYPES[type]) return res.status(400).json({ error: "Tipo de marcación no válido." });
  const now = new Date(), day = payrollDay(now);
  const rows = await AttendanceMark.findAll({ where: { employeeId: employee.id, markedAt: markRange(day, day) }, order: [["markedAt", "ASC"]] });
  const types = rows.map((row) => row.type);
  const duplicate = rows.some((row) => row.type === type && now - row.markedAt < 60000);
  if (duplicate) return res.status(409).json({ error: "Marcación duplicada; espera un minuto antes de intentar nuevamente.", code: "DUPLICATE_MARK" });
  const warning = types.includes(type) ? `Ya habías marcado “${MARK_TYPES[type]}” hoy.` : expectedNextMark(types) && expectedNextMark(types) !== type ? `La siguiente marcación esperada era “${MARK_TYPES[expectedNextMark(types)]}”.` : "";
  if (warning && !req.body.confirmWarning) return res.status(409).json({ error: warning, code: "CONFIRM_MARK" });
  const mark = await AttendanceMark.create({ employeeId: employee.id, type, markedAt: now, manual: false, method, recognitionScore, createdBy: req.user.id });
  if (method === "facial") await biometricAudit("FACIAL_MARK", req, { employeeId: employee.id, markId: mark.id, metadata: { type } });
  return res.status(201).json({ mark, employee: { id: employee.id, name: employee.name }, warning });
}

router.get("/payroll", asyncRoute(async (req, res) => {
  const sections = req.payrollSectionIds;
  const canManagePeople = sections.has("people");
  const needsEmployeeDirectory = canManagePeople || ["attendance", "deductions", "letters", "calculate", "events", "bonuses"].some((id) => sections.has(id));
  const [employees, config] = await Promise.all([
    needsEmployeeDirectory ? PayrollEmployee.findAll({
      attributes: canManagePeople ? undefined : ["id", "name"],
      order: [["name", "ASC"]],
    }) : [],
    sections.has("settings") ? payrollSettings() : {},
  ]);
  res.json({ employees, settings: config });
}));
router.get("/payroll/attendance", asyncRoute(async (req, res) => {
  res.json(await payrollMarks(readPayrollPeriod(req.query), true));
}));
router.post("/payroll/mark", asyncRoute(async (req, res) => {
  const employee = await PayrollEmployee.findOne({ where: { document: String(req.body.document || "").trim() } });
  return createRealtimeMark(req, res, employee, "document");
}));

router.get("/payroll/biometric-reader/templates", asyncRoute(async (_req, res) => {
  const templates = await BiometricTemplate.findAll({ where: { active: true }, include: [{ model: PayrollEmployee, as: "employee", attributes: ["id", "name", "active"], where: { active: true } }] });
  res.json(templates.map((row) => ({ employeeId: row.employeeId, employeeName: row.employee.name, algorithm: row.algorithm, template: decryptTemplate(row) })));
}));
router.post("/payroll/biometric-reader/mark", asyncRoute(async (req, res) => {
  const score = Number(req.body.score);
  if (!Number.isFinite(score) || score < 0 || score > 1) return res.status(400).json({ error: "Resultado biométrico no válido." });
  const template = await BiometricTemplate.findOne({ where: { employeeId: req.body.employeeId, active: true } });
  if (!template) return res.status(404).json({ error: "La plantilla ya no está disponible." });
  return createRealtimeMark(req, res, await PayrollEmployee.findByPk(req.body.employeeId), "facial", score);
}));

router.get("/payroll/biometrics", asyncRoute(async (_req, res) => {
  const employees = await PayrollEmployee.findAll({ attributes: ["id", "document", "name", "active"], order: [["name", "ASC"]] });
  const active = await BiometricTemplate.findAll({ where: { active: true }, attributes: ["id", "employeeId", "algorithm", "consentAt", "createdAt"] });
  const byEmployee = new Map(active.map((row) => [row.employeeId, row]));
  res.json(employees.map((employee) => ({ ...plain(employee), biometric: byEmployee.get(employee.id) || null })));
}));
router.put("/payroll/biometrics/:employeeId", asyncRoute(async (req, res) => {
  const vector = parseTemplate(req.body.template);
  if (!vector) return res.status(400).json({ error: "La plantilla facial no tiene el formato esperado." });
  if (!validateConsent(req.body)) return res.status(400).json({ error: "Debes confirmar la autorización informada y su versión." });
  const employee = await PayrollEmployee.findByPk(req.params.employeeId);
  if (!employee) return res.status(404).json({ error: "Empleado no encontrado." });
  if (!employee.active) return res.status(409).json({ error: "No se puede enrolar un empleado inactivo." });
  const encrypted = encryptTemplate(vector);
  const created = await sequelize.transaction(async (transaction) => {
    const previous = await BiometricTemplate.findOne({ where: { employeeId: employee.id, active: true }, transaction, lock: transaction.LOCK.UPDATE });
    if (previous) await previous.update({ active: false, retiredAt: new Date(), retiredBy: req.user.id, retireReason: "Reemplazo de plantilla" }, { transaction });
    const template = await BiometricTemplate.create({ employeeId: employee.id, ...encrypted, algorithm: BIOMETRIC_ALGORITHM, keyVersion: process.env.BIOMETRIC_KEY_VERSION || "v1", consentAt: new Date(), consentTextVersion: req.body.consentTextVersion, createdBy: req.user.id }, { transaction });
    await biometricAudit(previous ? "TEMPLATE_REPLACED" : "TEMPLATE_ENROLLED", req, { employeeId: employee.id, templateId: template.id, reason: String(req.body.identityVerification || "").slice(0, 500), metadata: { consentTextVersion: req.body.consentTextVersion } }, { transaction });
    return template;
  });
  res.status(201).json({ id: created.id, employeeId: created.employeeId, algorithm: created.algorithm, consentAt: created.consentAt });
}));
router.delete("/payroll/biometrics/:employeeId", asyncRoute(async (req, res) => {
  const reason = manualReason(req.body.reason);
  if (!reason) return res.status(400).json({ error: "Escribe un motivo de 5 a 500 caracteres." });
  const changed = await sequelize.transaction(async (transaction) => {
    const template = await BiometricTemplate.findOne({ where: { employeeId: req.params.employeeId, active: true }, transaction, lock: transaction.LOCK.UPDATE });
    if (!template) return false;
    await template.update({ active: false, retiredAt: new Date(), retiredBy: req.user.id, retireReason: reason }, { transaction });
    await biometricAudit("TEMPLATE_RETIRED", req, { employeeId: template.employeeId, templateId: template.id, reason }, { transaction });
    return true;
  });
  if (!changed) return res.status(404).json({ error: "No hay una plantilla activa." });
  res.status(204).end();
}));
router.post("/payroll/attendance", asyncRoute(async (req, res) => {
  const employee = await PayrollEmployee.findByPk(req.body.employeeId); if (!employee) return res.status(404).json({ error: "Persona no encontrada." });
  const { markedAt, type } = req.body;
  const time = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(markedAt || "") && isPayrollDate(markedAt.slice(0, 10))
    ? new Date(`${markedAt}:00-05:00`) : null;
  const reason = manualReason(req.body.reason);
  if (!Object.hasOwn(MARK_TYPES, type) || !time || !reason) return res.status(400).json({ error: "Completa persona, tipo, fecha, hora y un motivo de al menos 5 caracteres." });
  const mark = await AttendanceMark.create({ employeeId: employee.id, type, markedAt: time, manual: true, method: "manual", manualReason: reason, createdBy: req.user.id });
  await biometricAudit("MANUAL_MARK", req, { employeeId: employee.id, markId: mark.id, reason, metadata: { type, markedAt } });
  res.status(201).json(mark);
}));
router.delete("/payroll/attendance/:id", asyncRoute(async (req, res) => { const mark = await AttendanceMark.findByPk(req.params.id); if (!mark) return res.status(404).json({ error: "Marcación no encontrada." }); await biometricAudit("MARK_DELETED", req, { employeeId: mark.employeeId, markId: mark.id, reason: String(req.body?.reason || "Corrección desde asistencia").slice(0, 500), metadata: { type: mark.type, markedAt: mark.markedAt } }); await mark.destroy(); res.status(204).end(); }));
router.get("/payroll/employees", manageMasterPersonnel, asyncRoute(async (_req, res) => {
  const [employees, directory] = await Promise.all([
    PayrollEmployee.findAll({ order: [["name", "ASC"]] }),
    personnelDirectory({ onlyAvailable: false }),
  ]);
  res.json({ employees, legacy: directory.filter((person) => person.legacy) });
}));

async function availableMaster(id, transaction) {
  if (!personIdValid(id) || !await MasterItem.findOne({ where: { id, category: "personal" }, transaction })) {
    throw Object.assign(new Error("El registro de Personal en Maestros no existe."), { status: 404 });
  }
  if (await PayrollEmployee.findOne({ where: { masterItemId: id }, attributes: ["id"], transaction })) {
    throw Object.assign(new Error("Ese registro de Maestros ya está vinculado."), { status: 409 });
  }
}

router.post("/payroll/employees", manageMasterPersonnel, asyncRoute(async (req, res) => {
  const parsed = employeeInput(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  if (req.body.masterItemId) await availableMaster(req.body.masterItemId);
  const employee = await PayrollEmployee.create({
    ...parsed.value,
    masterItemId: req.body.masterItemId || null,
    history: [historyEntry("Persona creada desde Maestros", req.user)],
  });
  res.status(201).json(employee);
}));

router.put("/payroll/employees/:id", manageMasterPersonnel, asyncRoute(async (req, res) => {
  if (!personIdValid(req.params.id)) return res.status(400).json({ error: "El identificador de la persona no es válido." });
  const parsed = employeeInput(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const employee = await sequelize.transaction(async (transaction) => {
    const current = await PayrollEmployee.findByPk(req.params.id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!current) return null;
    const { document: _document, ...values } = parsed.value;
    const changes = Object.entries(values).filter(([key, value]) => {
      if (key === "salary") return Number(current.salary) !== value;
      return String(current[key] ?? "") !== String(value ?? "");
    }).map(([key]) => key);
    return current.update({
      ...values,
      history: changes.length ? [...current.history, historyEntry(`Campos actualizados: ${changes.join(", ")}`, req.user)] : current.history,
    }, { transaction });
  });
  if (!employee) return res.status(404).json({ error: "Persona no encontrada." });
  res.json(employee);
}));

router.post("/payroll/employees/:id/master-link", manageMasterPersonnel, asyncRoute(async (req, res) => {
  const { masterItemId } = req.body;
  const { id } = req.params;
  if (!personIdValid(id)) return res.status(400).json({ error: "El identificador de la persona no es válido." });
  if (!personIdValid(masterItemId)) return res.status(400).json({ error: "Elige un registro válido de Maestros." });
  const employee = await sequelize.transaction(async (transaction) => {
    const current = await PayrollEmployee.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!current || current.masterItemId === masterItemId) return current;
    if (current.masterItemId) throw Object.assign(new Error("La persona ya está vinculada a un registro de Maestros."), { status: 409 });
    await availableMaster(masterItemId, transaction);
    return current.update({
      masterItemId,
      history: [...current.history, historyEntry("Vinculada con el registro anterior de Maestros", req.user)],
    }, { transaction });
  });
  if (!employee) return res.status(404).json({ error: "Persona no encontrada." });
  res.json(employee);
}));
router.get("/payroll/deductions", asyncRoute(async (_req, res) => res.json(await PayrollDeduction.findAll({ include: [{ model: PayrollEmployee, as: "employee", attributes: ["id", "name"] }], order: [["date", "DESC"]] }))));
router.post("/payroll/deductions", asyncRoute(async (req, res) => { const amount = Number(req.body.amount); if (!await PayrollEmployee.findByPk(req.body.employeeId) || !["Consumo", "Préstamo", "Adelanto"].includes(req.body.kind) || !Number.isFinite(amount) || amount <= 0 || !isPayrollDate(req.body.date)) return res.status(400).json({ error: "Elige persona, tipo, fecha y un valor mayor que cero." }); res.status(201).json(await PayrollDeduction.create({ employeeId: req.body.employeeId, kind: req.body.kind, amount, date: req.body.date, description: String(req.body.description || "").slice(0, 500), createdBy: req.user.id })); }));
router.delete("/payroll/deductions/:id", asyncRoute(async (req, res) => { const count = await PayrollDeduction.destroy({ where: { id: req.params.id } }); if (!count) return res.status(404).json({ error: "Registro no encontrado." }); res.status(204).end(); }));
router.get("/payroll/calculate", asyncRoute(async (req, res) => {
  res.json(await payrollCalculation(readPayrollPeriod(req.query, { singleMonth: true })));
}));

router.get("/payroll/reports/:type", asyncRoute(async (req, res) => {
  const { type } = req.params;
  if (!Object.hasOwn(REPORT_SECTIONS, type)) return res.status(404).json({ error: "Reporte no encontrado." });
  if (!req.payrollSectionIds.has(REPORT_SECTIONS[type])) return denyModule(res);
  const period = readPayrollPeriod(req.query, { singleMonth: type === "liquidation" });
  res.json({ ...await payrollReport(type, period), period });
}));

for (const section of ["events", "bonuses"]) {
  const path = `/payroll/${section}`;
  const kinds = Object.keys(MOVEMENT_KINDS[section]);
  router.use(path, requirePayrollSection(section));
  router.get(path, asyncRoute(async (req, res) => {
    res.json(await payrollMovements(readPayrollPeriod(req.query), section, { includeVoided: true }));
  }));
  router.post(path, asyncRoute(async (req, res) => {
    const parsed = validateMovement(req.body, section);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const { employeeId } = req.body;
    if (!personIdValid(employeeId) || !await PayrollEmployee.findByPk(employeeId, { attributes: ["id"] })) {
      return res.status(400).json({ error: "Elige una persona válida." });
    }
    const movement = await PayrollMovement.create({ ...parsed.value, employeeId, createdBy: req.user.id, updatedBy: req.user.id });
    res.status(201).json(movement);
  }));
  router.put(`${path}/:id`, asyncRoute(async (req, res) => {
    const { id } = req.params;
    if (!personIdValid(id)) return res.status(400).json({ error: "El identificador del registro no es válido." });
    const parsed = validateMovement(req.body, section);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const [changed, [movement]] = await PayrollMovement.update({ ...parsed.value, updatedBy: req.user.id }, {
      where: { id, kind: { [Op.in]: kinds }, voidedAt: null },
      returning: true,
    });
    if (!changed) return res.status(409).json({ error: "El registro ya no está disponible para editar." });
    res.json(movement);
  }));
  router.post(`${path}/:id/void`, asyncRoute(async (req, res) => {
    const { id } = req.params;
    if (!personIdValid(id)) return res.status(400).json({ error: "El identificador del registro no es válido." });
    const reason = String(req.body.reason || "").trim();
    if (!reason || reason.length > 500) return res.status(400).json({ error: "Escribe un motivo de anulación de hasta 500 caracteres." });
    const [changed, [movement]] = await PayrollMovement.update({ voidReason: reason, voidedAt: new Date(), updatedBy: req.user.id }, {
      where: { id, kind: { [Op.in]: kinds }, voidedAt: null },
      returning: true,
    });
    if (!changed) return res.status(409).json({ error: "El registro ya no está disponible para anular." });
    res.json(movement);
  }));
}
router.get("/payroll/letters", asyncRoute(async (_req, res) => res.json(await LaborLetter.findAll({ include: [{ model: PayrollEmployee, as: "employee", attributes: ["id", "name"] }], order: [["issuedOn", "DESC"]] }))));
router.post("/payroll/letters", asyncRoute(async (req, res) => {
  const { employeeId, kind, detail } = req.body;
  if (!["Certificación laboral", "Llamado de atención", "Aviso de vacaciones", "Autorización de permiso"].includes(kind)) {
    return res.status(400).json({ error: "Selecciona una persona y un tipo de carta válidos." });
  }
  const employee = await PayrollEmployee.findByPk(employeeId);
  if (!employee) return res.status(400).json({ error: "Selecciona una persona y un tipo de carta válidos." });
  const letter = await LaborLetter.create({
    employeeId, kind, detail: String(detail || "").slice(0, 5000),
    issuedOn: new Date().toISOString().slice(0, 10), createdBy: req.user.id,
  });
  const { name, document, active, hireDate, position, salary } = employee;
  res.status(201).json({
    ...plain(letter),
    employee: kind === "Certificación laboral" ? { name, document, active, hireDate, position, salary } : { name, document },
  });
}));
router.put("/payroll/settings", asyncRoute(async (req, res) => { const next = { ...DEFAULT_PAYROLL_SETTINGS, ...req.body }; const numeric = ["smmlv", "transportAllowance", "monthlyHours", "dailyHours", "nightStart", "nightEnd", "healthPercent", "pensionPercent", "holidaySurchargePercent", "maxLunchMinutes", "lateToleranceMinutes"]; if (numeric.some((key) => !Number.isFinite(Number(next[key])) || Number(next[key]) < 0) || Number(next.monthlyHours) === 0 || Number(next.dailyHours) === 0 || !Array.isArray(next.holidays) || next.holidays.some((date) => !isPayrollDate(date))) return res.status(400).json({ error: "Los ajustes contienen valores no válidos." }); numeric.forEach((key) => { next[key] = Number(next[key]); }); await AppSetting.upsert({ key: "payroll_settings", value: JSON.stringify(next) }); res.json(next); }));

export default router;
