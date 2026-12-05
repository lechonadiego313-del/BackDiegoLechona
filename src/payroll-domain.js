export const DEFAULT_PAYROLL_SETTINGS = Object.freeze({
  smmlv: 1750905, transportAllowance: 249095, monthlyHours: 210, dailyHours: 7,
  nightStart: 19, nightEnd: 6, healthPercent: 4, pensionPercent: 4,
  holidaySurchargePercent: 90, maxLunchMinutes: 60, lateToleranceMinutes: 5,
  holidays: [], notificationWhatsapp: "573136828494",
});

export const MARK_TYPES = Object.freeze({ E: "Entrada", SA: "Salida a almuerzo", EA: "Entrada de almuerzo", S: "Salida del turno" });
const isoDate = (value) => new Date(value).toISOString().slice(0, 10);

export function validateDateRange(from, to) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from || "") || !/^\d{4}-\d{2}-\d{2}$/.test(to || "") || from > to) return "El rango de fechas no es válido.";
  return "";
}

export function nightHours(start, end, settings = DEFAULT_PAYROLL_SETTINGS) {
  let minutes = 0;
  for (let cursor = new Date(start).getTime(); cursor < new Date(end).getTime(); cursor += 60000) {
    const hour = new Date(cursor).getHours();
    if (hour >= settings.nightStart || hour < settings.nightEnd) minutes += 1;
  }
  return minutes / 60;
}

export function attendanceDays(employee, marks, from, to, settings = DEFAULT_PAYROLL_SETTINGS) {
  const grouped = {};
  marks.filter((mark) => mark.employeeId === employee.id && isoDate(mark.markedAt) >= from && isoDate(mark.markedAt) <= to)
    .sort((a, b) => new Date(a.markedAt) - new Date(b.markedAt))
    .forEach((mark) => { const key = isoDate(mark.markedAt); (grouped[key] ||= []).push(mark); });
  return Object.entries(grouped).sort(([a], [b]) => a.localeCompare(b)).map(([date, rows]) => {
    const times = {}; rows.forEach((row) => { if (!times[row.type]) times[row.type] = new Date(row.markedAt).getTime(); });
    const alerts = []; let workedHours = null; let extraHours = 0; let nightExtraHours = 0; let regularNightHours = 0;
    if (times.E && times.S) {
      workedHours = (times.S - times.E) / 36e5 - (times.SA && times.EA ? (times.EA - times.SA) / 36e5 : 0);
      extraHours = Math.max(0, workedHours - settings.dailyHours);
      nightExtraHours = extraHours ? nightHours(times.S - extraHours * 36e5, times.S, settings) : 0;
      regularNightHours = Math.max(0, nightHours(times.E, times.S, settings) - nightExtraHours);
    } else alerts.push({ level: "error", message: "Falta marcación" });
    if (employee.shiftStart && times.E) {
      const [hours, minutes] = employee.shiftStart.split(":").map(Number); const limit = new Date(times.E);
      limit.setHours(hours, minutes + settings.lateToleranceMinutes, 0, 0);
      if (times.E > limit.getTime()) alerts.push({ level: "warning", message: `Llegó tarde ${Math.round((times.E - limit.getTime()) / 60000)} min` });
    }
    if (times.SA && times.EA && (times.EA - times.SA) / 60000 > settings.maxLunchMinutes) alerts.push({ level: "warning", message: `Almuerzo de ${Math.round((times.EA - times.SA) / 60000)} min` });
    if (times.SA && !times.EA) alerts.push({ level: "error", message: "Sin entrada de almuerzo" });
    if (extraHours > 0) alerts.push({ level: "info", message: `Extras ${extraHours.toFixed(2)} h` });
    const sunday = new Date(`${date}T12:00:00`).getDay() === 0;
    return { date, times, workedHours, extraHours, nightExtraHours, regularNightHours, alerts, holiday: sunday || settings.holidays.includes(date) };
  });
}

export function calculatePayroll(employee, marks, deductions, from, to, settings = DEFAULT_PAYROLL_SETTINGS) {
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
  const contributionBase = base + overtime + surcharges; const health = contributionBase * settings.healthPercent / 100; const pension = contributionBase * settings.pensionPercent / 100;
  const solidarity = Number(employee.salary) >= 4 * settings.smmlv ? contributionBase * .01 : 0;
  const periodDeductions = deductions.filter((row) => row.employeeId === employee.id && row.date >= from && row.date <= to); const otherDeductions = periodDeductions.reduce((sum, row) => sum + Number(row.amount), 0);
  const earnings = base + overtime + surcharges + transportAllowance; const totalDeductions = health + pension + solidarity + otherDeductions;
  return { periodDays, base, dayOvertime, nightOvertime, holidayDayOvertime, holidayNightOvertime, nightSurcharge, holidaySurcharge, extraHours, overtime, surcharges, transportAllowance, contributionBase, health, pension, solidarity, otherDeductions, deductions: periodDeductions, earnings, totalDeductions, net: earnings - totalDeductions };
}

export function expectedNextMark(types) { return ["E", "SA", "EA", "S"][types.length] || null; }
