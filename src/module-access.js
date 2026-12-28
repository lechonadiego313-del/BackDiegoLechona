import { MODULES } from "./modules.js";

const PAYROLL_SECTIONS = [
  ["mark", "Marcar"],
  ["biometric-admin", "Administrar biometría"],
  ["attendance", "Asistencia"],
  ["people", "Personal"],
  ["deductions", "Consumos y préstamos"],
  ["calculate", "Nómina"],
  ["events", "Incapacidades y novedades"],
  ["bonuses", "Bonos y reconocimientos"],
  ["reports", "Reportes"],
  ["letters", "Cartas"],
  ["settings", "Ajustes"],
];
const payrollPermissionId = (id) => `payroll:${id}`;
const payrollPermissionIds = PAYROLL_SECTIONS.map(([id]) => payrollPermissionId(id));
const legacyPayrollPermissions = ["mark", "attendance", "people", "deductions", "calculate", "letters", "settings"].map(payrollPermissionId);

export const ACCESS_MODULES = [
  ...MODULES,
  ["dispatch-control", "Despacho y ventas"],
  ["payroll", "Nómina"],
  ["mae", "Maestros"],
  ["bk", "Backup / Datos"],
].map(([id, name]) => id === "payroll" ? {
  id,
  name,
  sections: PAYROLL_SECTIONS.map(([sectionId, sectionName]) => ({ id: payrollPermissionId(sectionId), name: sectionName })),
} : { id, name });

const accessModuleIds = ACCESS_MODULES.map(({ id }) => id);
const knownPermissions = new Set([...accessModuleIds, ...payrollPermissionIds]);

function normalizeGroupPermissions(ids) {
  return [...new Set(ids.flatMap((id) => id === "payroll" ? legacyPayrollPermissions : [id]))];
}

export function publicAccessGroup(group) {
  return { id: group.id, name: group.name, moduleIds: normalizeGroupPermissions(group.moduleIds) };
}

export function effectivePermissions(user) {
  const ids = user?.accessGroup?.moduleIds;
  const permissions = new Set(user?.role === "super" || user?.role === "user_admin"
    ? knownPermissions
    : normalizeGroupPermissions(Array.isArray(ids) ? ids : []));
  const payrollSectionIds = PAYROLL_SECTIONS
    .filter(([id]) => permissions.has(payrollPermissionId(id)))
    .map(([id]) => id);
  const moduleIds = accessModuleIds.filter((id) => id === "payroll" ? payrollSectionIds.length > 0 : permissions.has(id));
  return { moduleIds, payrollSectionIds };
}

export const canManageSavedData = (user) => ["super", "user_admin"].includes(user?.role);

export function validateAccessGroup(body) {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 100) return { error: "El nombre del grupo debe tener entre 1 y 100 caracteres." };
  if (!Array.isArray(body.moduleIds) || body.moduleIds.some((id) => !knownPermissions.has(id))) {
    return { error: "Selecciona módulos válidos para el grupo." };
  }
  return { name, moduleIds: normalizeGroupPermissions(body.moduleIds) };
}
