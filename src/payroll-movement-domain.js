import { isPayrollDate, validateDateRange } from "./payroll-domain.js";

export const MOVEMENT_KINDS = {
  events: {
    incapacity: "Incapacidad",
    vacation: "Vacaciones",
    leave: "Licencia o permiso",
    absence: "Ausencia",
    adjustment: "Otro ajuste",
  },
  bonuses: { bonus: "Bono", recognition: "Reconocimiento" },
};

export function validateMovement(body, section) {
  const { kind } = body;
  if (!Object.hasOwn(MOVEMENT_KINDS[section], kind)) return { error: "Elige un tipo válido para este registro." };
  const bonus = section === "bonuses";
  const startDate = body.startDate;
  const endDate = bonus ? startDate : body.endDate;
  const appliedOn = bonus ? startDate : body.appliedOn || null;
  if (validateDateRange(startDate, endDate) || (appliedOn && !isPayrollDate(appliedOn))) {
    return { error: "Revisa las fechas del registro y de aplicación." };
  }
  const amount = amountInput(body.amount);
  const contributionAdjustment = amountInput(body.contributionAdjustment);
  if (amount === null || contributionAdjustment === null) return { error: "Ingresa valores en pesos con hasta dos decimales." };
  if ((amount || contributionAdjustment) && !appliedOn) return { error: "Indica la fecha de aplicación en nómina." };
  if (kind === "bonus" && amount <= 0) return { error: "El valor del bono debe ser mayor que cero." };
  if (bonus && (amount < 0 || contributionAdjustment < 0 || contributionAdjustment > amount ||
      (amount > 0 && (body.contributionAdjustment === "" || body.contributionAdjustment == null)))) {
    return { error: "Indica un valor válido y la parte que suma a la base de aportes, desde cero hasta el valor del pago." };
  }
  const description = String(body.description || "").trim();
  const reference = String(body.reference || "").trim();
  if (!description || description.length > 500 || reference.length > 120) {
    return { error: "El detalle es obligatorio y admite hasta 500 caracteres. El soporte admite hasta 120." };
  }
  return { value: { kind, startDate, endDate, appliedOn, amount, contributionAdjustment, description, reference } };
}

function amountInput(value) {
  if (value == null || value === "") return 0;
  if (typeof value !== "number" && typeof value !== "string") return null;
  const text = String(value).trim();
  return /^-?\d{1,12}(\.\d{1,2})?$/.test(text) ? Number(text) : null;
}
