import { MasterItem, PayrollEmployee } from "./database.js";

export async function personnelDirectory({ onlyAvailable = true } = {}) {
  const [legacy, employees] = await Promise.all([
    MasterItem.findAll({ where: { category: "personal" }, order: [["value", "ASC"]] }),
    PayrollEmployee.findAll({ attributes: ["id", "masterItemId", "document", "name", "phone", "position", "hireDate", "shiftStart", "salary", "transportAllowance", "active", "history", "createdAt"] }),
  ]);
  const linked = new Set(employees.map((employee) => employee.masterItemId).filter(Boolean));
  const people = legacy.filter((item) => !linked.has(item.id)).map((item) => ({
    id: item.id,
    value: item.value,
    config: { cargo: item.config?.cargo || "", legacy: true },
    createdAt: item.createdAt,
    legacy: true,
  }));
  for (const employee of employees) {
    if (onlyAvailable && !employee.active) continue;
    people.push({
      id: employee.masterItemId || employee.id,
      value: employee.name,
      config: { employeeId: employee.id, masterItemId: employee.masterItemId, document: employee.document, phone: employee.phone, cargo: employee.position, hireDate: employee.hireDate, shiftStart: employee.shiftStart, salary: employee.salary, transportAllowance: employee.transportAllowance, active: employee.active, history: employee.history },
      createdAt: employee.createdAt,
      active: employee.active,
    });
  }
  return people.sort((a, b) => a.value.localeCompare(b.value, "es"));
}
