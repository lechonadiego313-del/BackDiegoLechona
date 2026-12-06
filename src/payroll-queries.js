import { Op } from "sequelize";
import { AppSetting, AttendanceMark, PayrollDeduction, PayrollEmployee, PayrollMovement } from "./database.js";
import { attendanceDays, calculatePayroll, DEFAULT_PAYROLL_SETTINGS, validateDateRange } from "./payroll-domain.js";
import { MOVEMENT_KINDS } from "./payroll-movement-domain.js";

export const personIdValid = (id) => typeof id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
const employeeJoin = { model: PayrollEmployee, as: "employee", attributes: ["id", "name"] };
const employeeScope = (id) => id ? { employeeId: id } : {};

export function readPayrollPeriod(query, { singleMonth = false } = {}) {
  const { from, to, employeeId = "" } = query;
  const error = validateDateRange(from, to);
  if (error) throw Object.assign(new Error(error), { status: 400 });
  if (employeeId && !personIdValid(employeeId)) throw Object.assign(new Error("Elige una persona válida."), { status: 400 });
  if (singleMonth && from.slice(0, 7) !== to.slice(0, 7)) {
    throw Object.assign(new Error("Selecciona fechas del mismo mes para liquidar."), { status: 400 });
  }
  return { from, to, employeeId };
}

export function markRange(from, to) {
  return { [Op.between]: [new Date(`${from}T00:00:00.000-05:00`), new Date(`${to}T23:59:59.999-05:00`)] };
}

export async function payrollSettings() {
  const row = await AppSetting.findByPk("payroll_settings");
  try {
    return { ...DEFAULT_PAYROLL_SETTINGS, ...(row ? JSON.parse(row.value) : {}) };
  } catch {
    return { ...DEFAULT_PAYROLL_SETTINGS };
  }
}

export function payrollMarks({ from, to, employeeId }, includeEmployee = false) {
  return AttendanceMark.findAll({
    where: { ...employeeScope(employeeId), markedAt: markRange(from, to) },
    ...(includeEmployee ? { include: [employeeJoin] } : { raw: true }),
    order: [["markedAt", "ASC"]],
  });
}

export function payrollDeductions({ from, to, employeeId }, includeEmployee = false) {
  return PayrollDeduction.findAll({
    where: { ...employeeScope(employeeId), date: { [Op.between]: [from, to] } },
    ...(includeEmployee ? { include: [employeeJoin] } : { raw: true }),
    order: [["date", "ASC"]],
  });
}

export function payrollMovements({ from, to, employeeId }, section, { includeVoided = false } = {}) {
  return PayrollMovement.findAll({
    where: {
      ...employeeScope(employeeId),
      kind: { [Op.in]: Object.keys(MOVEMENT_KINDS[section]) },
      ...(includeVoided ? {} : { voidedAt: null }),
      [Op.or]: [
        { startDate: { [Op.lte]: to }, endDate: { [Op.gte]: from } },
        { appliedOn: { [Op.between]: [from, to] } },
      ],
    },
    include: [employeeJoin],
    order: [["startDate", "DESC"], ["createdAt", "DESC"]],
  });
}

export async function payrollCalculation(period) {
  const { from, to, employeeId } = period;
  const [employees, marks, deductions, settings, movements] = await Promise.all([
    PayrollEmployee.findAll({
      where: { active: true, ...(employeeId ? { id: employeeId } : {}) },
      attributes: ["id", "name", "document", "position", "salary", "phone", "shiftStart", "transportAllowance"],
      order: [["name", "ASC"]],
      raw: true,
    }),
    payrollMarks(period),
    payrollDeductions(period),
    payrollSettings(),
    PayrollMovement.findAll({
      where: { ...employeeScope(employeeId), voidedAt: null, appliedOn: { [Op.between]: [from, to] } },
      raw: true,
    }),
  ]);
  return employees.map((employee) => {
    const { id, name, document, position, salary, phone } = employee;
    const { deductions: _deductions, ...payroll } = calculatePayroll(employee, marks, deductions, from, to, settings, movements);
    return { employee: { id, name, document, position, salary, phone }, payroll };
  });
}

export async function payrollAttendanceReport(period) {
  const [employees, marks, settings] = await Promise.all([
    PayrollEmployee.findAll({
      where: period.employeeId ? { id: period.employeeId } : {},
      attributes: ["id", "name", "shiftStart"],
      order: [["name", "ASC"]],
      raw: true,
    }),
    payrollMarks(period),
    payrollSettings(),
  ]);
  return employees.flatMap((employee) => attendanceDays(employee, marks, period.from, period.to, settings)
    .map((day) => ({ ...day, employee: employee.name })));
}
