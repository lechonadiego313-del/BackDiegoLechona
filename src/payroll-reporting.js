import { MOVEMENT_KINDS } from "./payroll-movement-domain.js";
import {
  payrollAttendanceReport, payrollCalculation, payrollDeductions, payrollMovements,
} from "./payroll-queries.js";

export const REPORT_SECTIONS = {
  liquidation: "calculate",
  attendance: "attendance",
  deductions: "deductions",
  events: "events",
  bonuses: "bonuses",
};

const column = (label, format = "text") => ({ label, format });
const money = (label) => column(label, "money");
const hours = (label) => column(label, "hours");
const time = (label) => column(label, "time");
const sum = (rows, index) => rows.reduce((total, row) => total + (Number(row[index]) || 0), 0);
const total = (rows, index, label, format = "money") => ({ label, format, value: sum(rows, index) });

export async function payrollReport(type, period) {
  if (type === "liquidation") {
    const calculations = await payrollCalculation(period);
    const rows = calculations.map(({ employee, payroll: p }) => [
      employee.name, employee.document, p.base, p.overtime, p.surcharges, p.transportAllowance,
      p.bonuses, p.adjustments, p.contributionBase, p.health, p.pension, p.solidarity,
      p.otherDeductions, p.earnings, p.totalDeductions, p.net,
    ]);
    return {
      title: "Liquidación de nómina",
      columns: [column("Persona"), column("Cédula"), ...[
        "Básico", "Horas extra", "Recargos", "Auxilio", "Bonos y reconocimientos", "Ajustes",
        "Base de aportes", "Salud", "Pensión", "Solidaridad", "Consumos y préstamos",
        "Devengado", "Deducciones", "Neto",
      ].map(money)],
      rows,
      totals: [total(rows, 13, "Devengado"), total(rows, 14, "Deducciones"), total(rows, 15, "Neto")],
    };
  }
  if (type === "attendance") {
    const days = await payrollAttendanceReport(period);
    const rows = days.map(({ employee, date, times, workedHours, extraHours, alerts }) => [
      employee, date, times.E, times.SA, times.EA, times.S, workedHours, extraHours,
      alerts.map(({ message }) => message).join(" · "),
    ]);
    return {
      title: "Asistencia y horas extra",
      columns: [column("Persona"), column("Fecha"), time("Entrada"), time("Salida a almuerzo"),
        time("Entrada de almuerzo"), time("Salida"), hours("Horas trabajadas"), hours("Horas extra"), column("Alertas")],
      rows,
      totals: [total(rows, 6, "Horas trabajadas", "hours"), total(rows, 7, "Horas extra", "hours")],
    };
  }
  if (type === "deductions") {
    const deductions = await payrollDeductions(period, true);
    const rows = deductions.map((item) => [item.employee?.name, item.date, item.kind, item.description, item.amount]);
    return {
      title: "Consumos, préstamos y adelantos",
      columns: [column("Persona"), column("Fecha"), column("Tipo"), column("Detalle"), money("Valor")],
      rows,
      totals: [total(rows, 4, "Total descuentos")],
    };
  }
  const movements = await payrollMovements(period, type, { includeVoided: true });
  const rows = movements.map((item) => [
    item.employee?.name, MOVEMENT_KINDS[type][item.kind], item.startDate, item.endDate,
    item.appliedOn, item.amount, item.contributionAdjustment, item.description, item.reference,
    item.voidedAt ? "Anulado" : "Vigente", item.voidReason,
  ]);
  const applied = rows.filter((row) => row[9] === "Vigente" && row[4] && row[4] >= period.from && row[4] <= period.to);
  return {
    title: type === "events" ? "Incapacidades y novedades" : "Bonos y reconocimientos",
    columns: [column("Persona"), column("Tipo"), column("Desde"), column("Hasta"), column("Aplicación en nómina"),
      money("Valor"), money("Ajuste a base de aportes"), column("Detalle"), column("Soporte"), column("Estado"), column("Motivo de anulación")],
    rows,
    totals: [total(applied, 5, "Valor aplicado en el periodo"), total(applied, 6, "Ajuste a base de aportes")],
  };
}
