export const DEFAULT_PAYROLL_SETTINGS = Object.freeze({
  smmlv: 1750905, transportAllowance: 249095, monthlyHours: 210, dailyHours: 7,
  nightStart: 19, nightEnd: 6, healthPercent: 4, pensionPercent: 4,
  holidaySurchargePercent: 90, maxLunchMinutes: 60, lateToleranceMinutes: 5,
  holidays: [], notificationWhatsapp: "573136828494",
});

export const MARK_TYPES = Object.freeze({ E: "Entrada", SA: "Salida a almuerzo", EA: "Entrada de almuerzo", S: "Salida del turno" });
const COLOMBIA_OFFSET_MS = 5 * 3600000;

export function payrollDay(value) {
  return new Date(new Date(value).getTime() - COLOMBIA_OFFSET_MS).toISOString().slice(0, 10);
}

export function isPayrollDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function validateDateRange(from, to) {
  return isPayrollDate(from) && isPayrollDate(to) && from <= to ? "" : "El rango de fechas no es válido.";
}

export function nightHours(start, end, settings = DEFAULT_PAYROLL_SETTINGS) {
  let minutes = 0;
  for (let cursor = new Date(start).getTime(); cursor < new Date(end).getTime(); cursor += 60000) {
    const hour = new Date(cursor - COLOMBIA_OFFSET_MS).getUTCHours();
    if (hour >= settings.nightStart || hour < settings.nightEnd) minutes += 1;
  }
  return minutes / 60;
}

export function attendanceDays(employee, marks, from, to, settings = DEFAULT_PAYROLL_SETTINGS) {
  const grouped = {};
  marks.filter((mark) => mark.employeeId === employee.id && payrollDay(mark.markedAt) >= from && payrollDay(mark.markedAt) <= to)
    .sort((a, b) => new Date(a.markedAt) - new Date(b.markedAt))
    .forEach((mark) => { const key = payrollDay(mark.markedAt); (grouped[key] ||= []).push(mark); });
  return Object.entries(grouped).sort(([a], [b]) => a.localeCompare(b)).map(([date, rows]) => {
    const times = {}; rows.forEach((row) => { if (!times[row.type]) times[row.type] = new Date(row.markedAt).getTime(); });
    const punches = rows.filter((row) => row.type === "E" || row.type === "S");
    if (punches.length) {
      times.E = new Date(punches[0].markedAt).getTime();
      delete times.S;
      if (punches.length > 1) times.S = new Date(punches.at(-1).markedAt).getTime();
    }
    const alerts = []; let workedHours = null; let extraHours = 0; let nightExtraHours = 0; let regularNightHours = 0;
    if (times.E && times.S) {
      if (times.S <= times.E || (times.SA && times.EA && !(times.E <= times.SA && times.SA < times.EA && times.EA <= times.S))) {
        alerts.push({ level: "error", message: "Orden de marcaciones inválido" });
      } else {
        const intervals = times.SA && times.EA ? [[times.E, times.SA], [times.EA, times.S]] : [[times.E, times.S]];
        workedHours = intervals.reduce((sum, [start, end]) => sum + (end - start) / 36e5, 0);
        extraHours = Math.max(0, workedHours - settings.dailyHours);
        let extraRemaining = extraHours * 36e5;
        for (const [start, end] of [...intervals].reverse()) {
          const extra = Math.min(extraRemaining, end - start);
          nightExtraHours += nightHours(end - extra, end, settings);
          regularNightHours += nightHours(start, end - extra, settings);
          extraRemaining -= extra;
        }
      }
    } else alerts.push({ level: "error", message: "Falta marcación" });
    if (employee.shiftStart && times.E) {
      const shift = new Date(`${date}T${employee.shiftStart}:00-05:00`).getTime();
      const limit = shift + settings.lateToleranceMinutes * 60000;
      if (times.E > limit) alerts.push({ level: "warning", message: `Llegó tarde ${Math.round((times.E - limit) / 60000)} min` });
    }
    if (times.SA && times.EA && (times.EA - times.SA) / 60000 > settings.maxLunchMinutes) alerts.push({ level: "warning", message: `Almuerzo de ${Math.round((times.EA - times.SA) / 60000)} min` });
    if (times.SA && !times.EA) alerts.push({ level: "error", message: "Sin entrada de almuerzo" });
    if (extraHours > 0) alerts.push({ level: "info", message: `Extras ${extraHours.toFixed(2)} h` });
    const sunday = new Date(`${date}T12:00:00Z`).getUTCDay() === 0;
    return { date, times, workedHours, extraHours, nightExtraHours, regularNightHours, alerts, holiday: sunday || settings.holidays.includes(date) };
  });
}

export function calculatePayroll(employee, marks, deductions, from, to, settings = DEFAULT_PAYROLL_SETTINGS, movements = []) {
  const periodDays = Math.min(30, Math.round((new Date(`${to}T12:00:00`) - new Date(`${from}T12:00:00`)) / 864e5) + 1);
  const hourly = Number(employee.salary) / settings.monthlyHours; const base = Number(employee.salary) / 30 * periodDays;
  let dayOvertime = 0, nightOvertime = 0, holidayDayOvertime = 0, holidayNightOvertime = 0, nightSurcharge = 0, holidaySurcharge = 0, extraHours = 0;
  attendanceDays(employee, marks, from, to, settings).forEach((day) => {
    if (day.workedHours == null) return; const regular = Math.min(day.workedHours, settings.dailyHours); const dayExtra = day.extraHours - day.nightExtraHours;
    if (day.holiday) { holidaySurcharge += regular * hourly * settings.holidaySurchargePercent / 100; holidayDayOvertime += dayExtra * hourly * 2; holidayNightOvertime += day.nightExtraHours * hourly * 2.5; }
    else { dayOvertime += dayExtra * hourly * 1.25; nightOvertime += day.nightExtraHours * hourly * 1.75; }
    nightSurcharge += day.regularNightHours * hourly * .35; extraHours += day.extraHours;
  });
  const overtime = dayOvertime + nightOvertime + holidayDayOvertime + holidayNightOvertime; const surcharges = nightSurcharge + holidaySurcharge;
  const transportAllowance = employee.transportAllowance && Number(employee.salary) <= 2 * settings.smmlv ? settings.transportAllowance / 30 * periodDays : 0;
  const applied = movements.filter((row) => row.employeeId === employee.id && !row.voidedAt && row.appliedOn && row.appliedOn >= from && row.appliedOn <= to);
  const sumMovements = (items, field) => items.reduce((sum, row) => sum + Math.round(Number(row[field] || 0) * 100), 0) / 100;
  const bonuses = sumMovements(applied.filter((row) => row.kind === "bonus" || row.kind === "recognition"), "amount");
  const adjustments = sumMovements(applied.filter((row) => row.kind !== "bonus" && row.kind !== "recognition"), "amount");
  const contributionAdjustment = sumMovements(applied, "contributionAdjustment");
  const contributionBase = Math.max(0, base + overtime + surcharges + contributionAdjustment);
  const health = contributionBase * settings.healthPercent / 100;
  const pension = contributionBase * settings.pensionPercent / 100;
  const solidarity = Number(employee.salary) >= 4 * settings.smmlv ? contributionBase * .01 : 0;
  const periodDeductions = deductions.filter((row) => row.employeeId === employee.id && row.date >= from && row.date <= to); const otherDeductions = periodDeductions.reduce((sum, row) => sum + Number(row.amount), 0);
  const earnings = base + overtime + surcharges + transportAllowance + bonuses + adjustments; const totalDeductions = health + pension + solidarity + otherDeductions;
  return { periodDays, base, dayOvertime, nightOvertime, holidayDayOvertime, holidayNightOvertime, nightSurcharge, holidaySurcharge, extraHours, overtime, surcharges, transportAllowance, bonuses, adjustments, contributionAdjustment, contributionBase, health, pension, solidarity, otherDeductions, deductions: periodDeductions, earnings, totalDeductions, net: earnings - totalDeductions };
}

export function expectedNextMark(types) { return ["E", "SA", "EA", "S"][types.length] || null; }
