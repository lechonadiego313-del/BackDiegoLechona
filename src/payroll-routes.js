import { Router } from "express";
import { Op } from "sequelize";
import { AppSetting, AttendanceMark, LaborLetter, PayrollDeduction, PayrollEmployee } from "./database.js";
import { calculatePayroll, DEFAULT_PAYROLL_SETTINGS, expectedNextMark, MARK_TYPES, validateDateRange } from "./payroll-domain.js";

const router = Router(); const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const requireSuper = (req, res, next) => req.user?.role === "super" ? next() : res.status(403).json({ error: "Solo el super administrador puede administrar nómina." });
const dateOnly = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value || "");
const uuid = (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ""));
const plain = (row) => row?.get ? row.get({ plain: true }) : row;
async function settings() { const row = await AppSetting.findByPk("payroll_settings"); try { return { ...DEFAULT_PAYROLL_SETTINGS, ...(row ? JSON.parse(row.value) : {}) }; } catch { return { ...DEFAULT_PAYROLL_SETTINGS }; } }
function employeeInput(body) {
  const document = String(body.document || "").trim(), name = String(body.name || "").trim(), salary = Number(body.salary);
  if (!document || !name) return { error: "Nombre y cédula son obligatorios." }; if (!Number.isFinite(salary) || salary <= 0) return { error: "El sueldo debe ser mayor que cero." };
  const shiftStart = String(body.shiftStart || "").trim(); if (shiftStart && !/^([01]\d|2[0-3]):[0-5]\d$/.test(shiftStart)) return { error: "La hora de turno no es válida." };
  if (body.hireDate && !dateOnly(body.hireDate)) return { error: "La fecha de ingreso no es válida." };
  return { value: { document: document.slice(0, 30), name: name.slice(0, 160), phone: String(body.phone || "").trim().slice(0, 30), position: String(body.position || "").trim().slice(0, 120), hireDate: body.hireDate || null, shiftStart, salary, transportAllowance: body.transportAllowance !== false, active: body.active !== false } };
}
const historyEntry = (text, user) => ({ at: new Date().toISOString(), text, by: user.name || user.username });

router.get("/payroll", asyncRoute(async (req, res) => {
  const isSuper = req.user?.role === "super";
  const employees = await PayrollEmployee.findAll({ attributes: isSuper ? undefined : ["id", "document", "name", "active"], order: [["name", "ASC"]] });
  res.json({ employees, settings: isSuper ? await settings() : {} });
}));
router.get("/payroll/attendance", requireSuper, asyncRoute(async (req, res) => {
  const from = String(req.query.from || ""), to = String(req.query.to || ""); const error = validateDateRange(from, to); if (error) return res.status(400).json({ error });
  const where = { markedAt: { [Op.gte]: new Date(`${from}T00:00:00`), [Op.lte]: new Date(`${to}T23:59:59.999`) } }; if (req.query.employeeId) where.employeeId = req.query.employeeId;
  res.json(await AttendanceMark.findAll({ where, include: [{ model: PayrollEmployee, as: "employee", attributes: ["id", "name", "document", "shiftStart"] }], order: [["markedAt", "ASC"]] }));
}));
router.post("/payroll/mark", asyncRoute(async (req, res) => {
  const employee = await PayrollEmployee.findOne({ where: { document: String(req.body.document || "").trim() } });
  if (!employee) return res.status(404).json({ error: "Cédula no registrada." }); if (!employee.active) return res.status(409).json({ error: "Usuario inactivo." });
  const type = String(req.body.type || ""); if (!MARK_TYPES[type]) return res.status(400).json({ error: "Tipo de marcación no válido." });
  const now = new Date(), start = new Date(now); start.setHours(0, 0, 0, 0); const end = new Date(now); end.setHours(23, 59, 59, 999);
  const rows = await AttendanceMark.findAll({ where: { employeeId: employee.id, markedAt: { [Op.between]: [start, end] } }, order: [["markedAt", "ASC"]] });
  const types = rows.map((row) => row.type), warning = types.includes(type) ? `Ya habías marcado “${MARK_TYPES[type]}” hoy.` : expectedNextMark(types) && expectedNextMark(types) !== type ? `La siguiente marcación esperada era “${MARK_TYPES[expectedNextMark(types)]}”.` : "";
  if (warning && !req.body.confirmWarning) return res.status(409).json({ error: warning, code: "CONFIRM_MARK" });
  const mark = await AttendanceMark.create({ employeeId: employee.id, type, markedAt: now, manual: false, createdBy: req.user.id }); res.status(201).json({ mark, employee: plain(employee), warning });
}));
router.post("/payroll/attendance", requireSuper, asyncRoute(async (req, res) => {
  const employee = await PayrollEmployee.findByPk(req.body.employeeId); if (!employee) return res.status(404).json({ error: "Persona no encontrada." });
  if (!MARK_TYPES[req.body.type] || Number.isNaN(new Date(req.body.markedAt).getTime())) return res.status(400).json({ error: "Completa persona, tipo, fecha y hora válidos." });
  res.status(201).json(await AttendanceMark.create({ employeeId: employee.id, type: req.body.type, markedAt: req.body.markedAt, manual: true, createdBy: req.user.id }));
}));
router.delete("/payroll/attendance/:id", requireSuper, asyncRoute(async (req, res) => { const count = await AttendanceMark.destroy({ where: { id: req.params.id } }); if (!count) return res.status(404).json({ error: "Marcación no encontrada." }); res.status(204).end(); }));
router.post("/payroll/employees", requireSuper, asyncRoute(async (req, res) => { const parsed = employeeInput(req.body); if (parsed.error) return res.status(400).json({ error: parsed.error }); parsed.value.history = [historyEntry("Persona creada", req.user)]; res.status(201).json(await PayrollEmployee.create(parsed.value)); }));
router.put("/payroll/employees/:id", requireSuper, asyncRoute(async (req, res) => { if (!uuid(req.params.id)) return res.status(400).json({ error: "El identificador de la persona no es válido." }); const employee = await PayrollEmployee.findByPk(req.params.id); if (!employee) return res.status(404).json({ error: "Persona no encontrada." }); const parsed = employeeInput(req.body); if (parsed.error) return res.status(400).json({ error: parsed.error }); const changes = Object.entries(parsed.value).filter(([key, value]) => String(employee[key] ?? "") !== String(value ?? "")).map(([key]) => key); await employee.update({ ...parsed.value, history: changes.length ? [...employee.history, historyEntry(`Campos actualizados: ${changes.join(", ")}`, req.user)] : employee.history }); res.json(employee); }));
router.get("/payroll/deductions", requireSuper, asyncRoute(async (_req, res) => res.json(await PayrollDeduction.findAll({ include: [{ model: PayrollEmployee, as: "employee", attributes: ["id", "name"] }], order: [["date", "DESC"]] }))));
router.post("/payroll/deductions", requireSuper, asyncRoute(async (req, res) => { const amount = Number(req.body.amount); if (!await PayrollEmployee.findByPk(req.body.employeeId) || !["Consumo", "Préstamo", "Adelanto"].includes(req.body.kind) || !Number.isFinite(amount) || amount <= 0 || !dateOnly(req.body.date)) return res.status(400).json({ error: "Elige persona, tipo, fecha y un valor mayor que cero." }); res.status(201).json(await PayrollDeduction.create({ employeeId: req.body.employeeId, kind: req.body.kind, amount, date: req.body.date, description: String(req.body.description || "").slice(0, 500), createdBy: req.user.id })); }));
router.delete("/payroll/deductions/:id", requireSuper, asyncRoute(async (req, res) => { const count = await PayrollDeduction.destroy({ where: { id: req.params.id } }); if (!count) return res.status(404).json({ error: "Registro no encontrado." }); res.status(204).end(); }));
router.get("/payroll/calculate", requireSuper, asyncRoute(async (req, res) => { const from = String(req.query.from || ""), to = String(req.query.to || ""); const error = validateDateRange(from, to); if (error) return res.status(400).json({ error }); const employees = await PayrollEmployee.findAll({ where: { active: true }, order: [["name", "ASC"]] }); const marks = (await AttendanceMark.findAll({ where: { markedAt: { [Op.gte]: new Date(`${from}T00:00:00`), [Op.lte]: new Date(`${to}T23:59:59.999`) } } })).map(plain); const deductions = (await PayrollDeduction.findAll({ where: { date: { [Op.between]: [from, to] } } })).map(plain); const config = await settings(); res.json(employees.map((row) => { const employee = plain(row); return { employee, payroll: calculatePayroll(employee, marks, deductions, from, to, config) }; })); }));
router.get("/payroll/letters", requireSuper, asyncRoute(async (_req, res) => res.json(await LaborLetter.findAll({ include: [{ model: PayrollEmployee, as: "employee", attributes: ["id", "name"] }], order: [["issuedOn", "DESC"]] }))));
router.post("/payroll/letters", requireSuper, asyncRoute(async (req, res) => { if (!await PayrollEmployee.findByPk(req.body.employeeId) || !["Certificación laboral", "Llamado de atención", "Aviso de vacaciones", "Autorización de permiso"].includes(req.body.kind)) return res.status(400).json({ error: "Selecciona una persona y un tipo de carta válidos." }); res.status(201).json(await LaborLetter.create({ employeeId: req.body.employeeId, kind: req.body.kind, detail: String(req.body.detail || "").slice(0, 5000), issuedOn: new Date().toISOString().slice(0, 10), createdBy: req.user.id })); }));
router.put("/payroll/settings", requireSuper, asyncRoute(async (req, res) => { const next = { ...DEFAULT_PAYROLL_SETTINGS, ...req.body }; const numeric = ["smmlv", "transportAllowance", "monthlyHours", "dailyHours", "nightStart", "nightEnd", "healthPercent", "pensionPercent", "holidaySurchargePercent", "maxLunchMinutes", "lateToleranceMinutes"]; if (numeric.some((key) => !Number.isFinite(Number(next[key])) || Number(next[key]) < 0) || !Array.isArray(next.holidays) || next.holidays.some((date) => !dateOnly(date))) return res.status(400).json({ error: "Los ajustes contienen valores no válidos." }); numeric.forEach((key) => { next[key] = Number(next[key]); }); await AppSetting.upsert({ key: "payroll_settings", value: JSON.stringify(next) }); res.json(next); }));

export default router;
