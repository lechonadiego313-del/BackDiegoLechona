import assert from "node:assert/strict";
import test from "node:test";
import { effectivePermissions, publicAccessGroup, validateAccessGroup } from "../src/module-access.js";

test("Nómina appears only when the account can open a section", () => {
  const accessGroup = { moduleIds: ["agua", "payroll:mark", "payroll:letters", "payroll:unknown"] };
  assert.deepEqual(effectivePermissions({ role: "user", accessGroup }), {
    moduleIds: ["agua", "payroll"],
    payrollSectionIds: ["mark", "letters"],
  });
  accessGroup.moduleIds = ["agua"];
  assert.deepEqual(effectivePermissions({ role: "user", accessGroup }), {
    moduleIds: ["agua"],
    payrollSectionIds: [],
  });
});

test("legacy groups and administrators retain all payroll sections", () => {
  const allSections = ["mark", "attendance", "people", "deductions", "calculate", "letters", "settings"];
  const adminSections = ["mark", "biometric-admin", "attendance", "people", "deductions", "calculate", "letters", "settings"];
  for (const role of ["super", "user_admin"]) {
    const permissions = effectivePermissions({ role }).payrollSectionIds;
    assert.deepEqual(new Set(permissions), new Set([...adminSections, "events", "bonuses", "reports"]));
  }
  const group = { id: "legacy", name: "Nómina", moduleIds: ["payroll"] };
  assert.deepEqual(effectivePermissions({ role: "user", accessGroup: group }).payrollSectionIds, allSections);
  assert.deepEqual(publicAccessGroup(group).moduleIds, allSections.map((id) => `payroll:${id}`));
});

test("group settings save explicit, valid payroll permissions", () => {
  assert.deepEqual(validateAccessGroup({ name: " Operación ", moduleIds: ["payroll:mark", "agua", "payroll:mark"] }), {
    name: "Operación",
    moduleIds: ["payroll:mark", "agua"],
  });
  assert.ok(validateAccessGroup({ name: "Operación", moduleIds: ["payroll:unknown"] }).error);
});
