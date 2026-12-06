import { MODULES } from "./modules.js";

export const ACCESS_MODULES = [
  ...MODULES,
  ["dispatch-control", "Despacho y ventas"],
  ["payroll", "Nómina"],
  ["mae", "Maestros"],
  ["bk", "Backup / Datos"],
].map(([id, name]) => ({ id, name }));

const accessModuleIds = new Set(ACCESS_MODULES.map(({ id }) => id));

export function isAdministrator(user) {
  return user?.role === "super" || user?.role === "user_admin";
}

export function effectiveModuleIds(user) {
  return isAdministrator(user)
    ? [...accessModuleIds]
    : (user?.accessGroup?.moduleIds || []).filter((id) => accessModuleIds.has(id));
}

export function validateAccessGroup(body) {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 100) return { error: "El nombre del grupo debe tener entre 1 y 100 caracteres." };
  if (!Array.isArray(body.moduleIds) || body.moduleIds.some((id) => !accessModuleIds.has(id))) {
    return { error: "Selecciona módulos válidos para el grupo." };
  }
  return { name, moduleIds: [...new Set(body.moduleIds)] };
}
