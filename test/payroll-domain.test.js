import test from "node:test";
import assert from "node:assert/strict";
import { attendanceDays, calculatePayroll, DEFAULT_PAYROLL_SETTINGS, expectedNextMark, nightHours, validateDateRange } from "../src/payroll-domain.js";

const employee = { id: "e1", salary: 1750905, transportAllowance: true, shiftStart: "08:00" };
const at = (date, time) => `${date}T${time}:00-05:00`;

test("validates payroll periods and expected attendance order", () => {
  assert.equal(validateDateRange("2026-12-01", "2026-12-15"), "");
  assert.match(validateDateRange("2026-12-20", "2026-12-01"), /rango/i);
  assert.equal(expectedNextMark(["E", "SA"]), "EA");
});

test("attendance calculates lunch, overtime, lateness and missing marks", () => {
  const marks = [
    { employeeId: "e1", type: "E", markedAt: at("2026-12-01", "08:10") },
    { employeeId: "e1", type: "SA", markedAt: at("2026-12-01", "12:00") },
    { employeeId: "e1", type: "EA", markedAt: at("2026-12-01", "13:05") },
    { employeeId: "e1", type: "S", markedAt: at("2026-12-01", "17:20") },
    { employeeId: "e1", type: "E", markedAt: at("2026-12-02", "08:00") },
  ];
  const days = attendanceDays(employee, marks, "2026-12-01", "2026-12-02");
  assert.equal(days.length, 2);
  assert.ok(days[0].extraHours > 1);
  assert.ok(days[0].alerts.some((row) => /tarde/.test(row.message)));
  assert.ok(days[0].alerts.some((row) => /Almuerzo/.test(row.message)));
  assert.ok(days[1].alerts.some((row) => /Falta/.test(row.message)));
});

test("night hours span the configured boundary", () => {
  assert.equal(nightHours(at("2026-12-01", "18:00"), at("2026-12-01", "21:00")), 2);
});

test("payroll applies base, allowance, contributions and period deductions", () => {
  const marks = [{ employeeId: "e1", type: "E", markedAt: at("2026-12-01", "08:00") }, { employeeId: "e1", type: "S", markedAt: at("2026-12-01", "16:00") }];
  const result = calculatePayroll(employee, marks, [{ employeeId: "e1", amount: 50000, date: "2026-12-05" }], "2026-12-01", "2026-12-15", DEFAULT_PAYROLL_SETTINGS);
  assert.equal(result.periodDays, 15);
  assert.equal(result.base, employee.salary / 2);
  assert.ok(Math.abs(result.transportAllowance - DEFAULT_PAYROLL_SETTINGS.transportAllowance / 2) < 0.001);
  assert.equal(result.otherDeductions, 50000);
  assert.equal(result.net, result.earnings - result.totalDeductions);
});
