import { MasterItem, PayrollEmployee } from "./database.js";

export async function personnelDirectory({ onlyAvailable = true } = {}) {
  const [legacy, employees] = await Promise.all([
    MasterItem.findAll({ where: { category: "personal" }, order: [["value", "ASC"]] }),
    PayrollEmployee.findAll({ attributes: ["id", "masterItemId", "name", "position", "active", "createdAt"] }),
  ]);
  const linked = new Set(employees.map((employee) => employee.masterItemId).filter(Boolean));
  const people = legacy.filter((item) => !linked.has(item.id)).map((item) => ({
    id: item.id,
    value: item.value,
    config: { cargo: item.config?.cargo || "" },
    createdAt: item.createdAt,
    legacy: true,
  }));
  for (const employee of employees) {
    if (onlyAvailable && !employee.active) continue;
    people.push({
      id: employee.masterItemId || employee.id,
      value: employee.name,
      config: { cargo: employee.position },
      createdAt: employee.createdAt,
      active: employee.active,
    });
  }
  return people.sort((a, b) => a.value.localeCompare(b.value, "es"));
}
