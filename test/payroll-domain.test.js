import test from "node:test";
import assert from "node:assert/strict";
import { attendanceDays, calculatePayroll, DEFAULT_PAYROLL_SETTINGS, expectedNextMark, nightHours, payrollDay, validateDateRange } from "../src/payroll-domain.js";

test("attendance uses the first and last punches and leaves a lone punch open", () => {
  const employee = { id: "e1" };
  const date = "2026-12-28";
  const start = new Date(`${date}T08:00:00-05:00`);
  const middle = new Date(`${date}T12:30:00-05:00`);
  const end = new Date(`${date}T17:05:00-05:00`);
  const marks = [start, middle, end].map((markedAt, index) => ({ employeeId: employee.id, markedAt, type: index === 0 ? "E" : "S" }));
  const [day] = attendanceDays(employee, marks, date, date);
  assert.deepEqual(day.times, { E: +start, S: +end });
  assert.equal(day.workedHours, 545 / 60);
  assert.deepEqual(attendanceDays(employee, marks.slice(0, 1), date, date)[0].times, { E: +start });
});

import { validateMovement } from "../src/payroll-movement-domain.js";

const employee = { id: "e1", salary: 1750905, transportAllowance: true, shiftStart: "08:00" };
const at = (date, time) => `${date}T${time}:00-05:00`;

test("validates payroll periods and expected attendance order", () => {
  assert.equal(validateDateRange("2026-12-01", "2026-12-15"), "");
  assert.match(validateDateRange("2026-12-20", "2026-12-01"), /rango/i);
  assert.match(validateDateRange("2026-02-29", "2026-03-01"), /rango/i);
  assert.equal(payrollDay("2026-12-02T02:30:00Z"), "2026-12-01");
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

test("only applied, current movements for the employee affect earnings and contributions", () => {
  const from = "2026-12-01", to = "2026-12-15";
  const movement = (fields) => ({ employeeId: "e1", kind: "bonus", appliedOn: "2026-12-10", amount: "100000", ...fields });
  const original = calculatePayroll(employee, [], [], from, to);
  const result = calculatePayroll(employee, [], [], from, to, DEFAULT_PAYROLL_SETTINGS, [
    movement({ contributionAdjustment: "75000" }),
    movement({ kind: "incapacity", amount: "-20000", contributionAdjustment: "-10000" }),
    movement({ kind: "leave", appliedOn: null }), movement({ employeeId: "other" }),
    movement({ voidedAt: "2026-12-11" }), movement({ appliedOn: "2026-12-20" }),
  ]);
  assert.equal(result.bonuses, 100000);
  assert.equal(result.adjustments, -20000);
  assert.equal(result.earnings, original.earnings + 80000);
  assert.equal(result.contributionBase, original.contributionBase + 65000);
  assert.equal(Math.round(result.net - original.net), 74800);
});

test("movement input requires application dates and explicit bonus contribution amounts", () => {
  const record = { kind: "incapacity", startDate: "2026-12-01", endDate: "2026-12-05", description: "Soporte recibido" };
  assert.equal(validateMovement(record, "events").value.appliedOn, null);
  assert.ok(validateMovement({ ...record, amount: -50 }, "events").error);
  assert.ok(validateMovement({ ...record, endDate: "2026-12-00" }, "events").error);
  const bonus = { ...record, kind: "bonus", amount: 30 };
  assert.ok(validateMovement(bonus, "bonuses").error);
  assert.ok(validateMovement({ ...bonus, contributionAdjustment: 31 }, "bonuses").error);
  assert.equal(validateMovement({ ...bonus, contributionAdjustment: 0 }, "bonuses").value.appliedOn, bonus.startDate);
  assert.equal(validateMovement({ ...record, kind: "recognition", amount: "" }, "bonuses").value.amount, 0);
});
