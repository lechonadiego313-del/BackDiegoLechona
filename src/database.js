import "dotenv/config";
import { Sequelize, DataTypes } from "sequelize";

if (!process.env.DATABASE_URL) {
  throw new Error("Falta DATABASE_URL. Configúrala con la cadena de conexión de Neon.");
}

function poolSetting(name, fallback, minimum, maximum) {
  const raw = process.env[name];
  if (raw == null || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} debe ser un entero entre ${minimum} y ${maximum}.`);
  }
  return value;
}

const poolMax = poolSetting("DB_POOL_MAX", 5, 1, 20);
const poolMin = poolSetting("DB_POOL_MIN", 0, 0, poolMax);
const poolAcquire = poolSetting("DB_POOL_ACQUIRE_MS", 30000, 1000, 120000);
const poolIdle = poolSetting("DB_POOL_IDLE_MS", 10000, 1000, 120000);

export const sequelize = new Sequelize(process.env.DATABASE_URL, {
  dialect: "postgres",
  benchmark: true,
  logging: process.env.LOG_DB_TIMING === "true"
    ? (_sql, elapsedMs) => console.info(`[db] ${Number(elapsedMs).toFixed(1)}ms`)
    : false,
  pool: { max: poolMax, min: poolMin, acquire: poolAcquire, idle: poolIdle },
  dialectOptions: {
    ssl: { require: true, rejectUnauthorized: false },
  },
});

const commonFields = () => ({
  id: { type: DataTypes.STRING(80), primaryKey: true, defaultValue: DataTypes.UUIDV4 },
  moduleId: { type: DataTypes.STRING(20), allowNull: false },
});

export const Document = sequelize.define(
  "Document",
  {
    ...commonFields(),
    name: { type: DataTypes.STRING(200), allowNull: false },
    tipo: { type: DataTypes.STRING(40), allowNull: false, defaultValue: "Otro" },
    ver: { type: DataTypes.STRING(40), allowNull: false, defaultValue: "1" },
    rev: { type: DataTypes.DATEONLY, allowNull: true },
    file: { type: DataTypes.STRING(255), allowNull: true },
    data: { type: DataTypes.TEXT, allowNull: true },
  },
  { tableName: "documents", timestamps: true },
);

export const Format = sequelize.define(
  "Format",
  {
    ...commonFields(),
    name: { type: DataTypes.STRING(200), allowNull: false },
    freq: { type: DataTypes.STRING(40), allowNull: false, defaultValue: "Diario" },
    fields: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    config: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
  },
  { tableName: "formats", timestamps: true },
);

export const Record = sequelize.define(
  "Record",
  {
    ...commonFields(),
    fmt: { type: DataTypes.STRING(100), allowNull: false },
    date: { type: DataTypes.DATEONLY, allowNull: false },
    resp: { type: DataTypes.STRING(160), allowNull: false, defaultValue: "" },
    obs: { type: DataTypes.TEXT, allowNull: false, defaultValue: "" },
    vals: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    times: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    devs: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    attachmentName: { type: DataTypes.STRING(255), allowNull: true },
    attachmentMime: { type: DataTypes.STRING(120), allowNull: true },
    attachmentData: { type: DataTypes.TEXT, allowNull: true },
  },
  { tableName: "records", timestamps: true },
);

export const RecordAttachment = sequelize.define(
  "RecordAttachment",
  {
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
    recordId: { type: DataTypes.STRING(80), allowNull: false },
    name: { type: DataTypes.STRING(255), allowNull: false },
    mime: { type: DataTypes.STRING(120), allowNull: false },
    data: { type: DataTypes.TEXT, allowNull: false },
  },
  { tableName: "record_attachments", timestamps: true, indexes: [{ fields: ["recordId"] }] },
);

Record.hasMany(RecordAttachment, { as: "attachments", foreignKey: "recordId", onDelete: "CASCADE" });
RecordAttachment.belongsTo(Record, { as: "record", foreignKey: "recordId" });

export const Schedule = sequelize.define(
  "Schedule",
  {
    ...commonFields(),
    name: { type: DataTypes.STRING(200), allowNull: false },
    date: { type: DataTypes.DATEONLY, allowNull: false },
    rep: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "Única" },
    resp: { type: DataTypes.STRING(160), allowNull: false, defaultValue: "" },
    ok: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    doneOn: { type: DataTypes.DATEONLY, allowNull: true },
  },
  { tableName: "schedules", timestamps: true },
);

export const CorrectiveAction = sequelize.define(
  "CorrectiveAction",
  {
    ...commonFields(),
    desc: { type: DataTypes.TEXT, allowNull: false },
    resp: { type: DataTypes.STRING(160), allowNull: false, defaultValue: "" },
    due: { type: DataTypes.DATEONLY, allowNull: false },
    e: { type: DataTypes.STRING(40), allowNull: false, defaultValue: "Abierta" },
    cierre: { type: DataTypes.TEXT, allowNull: false, defaultValue: "" },
    rec: { type: DataTypes.STRING(80), allowNull: true },
    correction: { type: DataTypes.TEXT, allowNull: false, defaultValue: "" },
    cause: { type: DataTypes.TEXT, allowNull: false, defaultValue: "" },
    actionPlan: { type: DataTypes.TEXT, allowNull: false, defaultValue: "" },
    evidence: { type: DataTypes.TEXT, allowNull: false, defaultValue: "" },
    verification: { type: DataTypes.TEXT, allowNull: false, defaultValue: "" },
    closedBy: { type: DataTypes.STRING(160), allowNull: false, defaultValue: "" },
    closedOn: { type: DataTypes.DATEONLY, allowNull: true },
  },
  { tableName: "corrective_actions", timestamps: true },
);

export const ActionEvidence = sequelize.define(
  "ActionEvidence",
  {
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
    actionId: { type: DataTypes.STRING(80), allowNull: false },
    type: { type: DataTypes.STRING(40), allowNull: false, defaultValue: "Documento" },
    description: { type: DataTypes.STRING(500), allowNull: false },
    fileName: { type: DataTypes.STRING(255), allowNull: false },
    mimeType: { type: DataTypes.STRING(120), allowNull: false },
    data: { type: DataTypes.TEXT, allowNull: false },
  },
  { tableName: "action_evidences", timestamps: true, indexes: [{ fields: ["actionId"] }] },
);

CorrectiveAction.hasMany(ActionEvidence, { as: "evidences", foreignKey: "actionId", onDelete: "CASCADE" });
ActionEvidence.belongsTo(CorrectiveAction, { as: "action", foreignKey: "actionId" });

export const MasterItem = sequelize.define(
  "MasterItem",
  {
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
    category: { type: DataTypes.STRING(40), allowNull: false },
    value: { type: DataTypes.STRING(200), allowNull: false },
    config: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
  },
  {
    tableName: "master_items",
    timestamps: true,
    indexes: [{ unique: true, fields: ["category", "value"] }],
  },
);

export const SupplierDocument = sequelize.define("SupplierDocument", {
  id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
  supplierId: { type: DataTypes.UUID, allowNull: false },
  type: { type: DataTypes.STRING(80), allowNull: false },
  fileName: { type: DataTypes.STRING(255), allowNull: false },
  mimeType: { type: DataTypes.STRING(120), allowNull: false },
  data: { type: DataTypes.TEXT, allowNull: false },
  validUntil: { type: DataTypes.DATEONLY, allowNull: true },
  notes: { type: DataTypes.STRING(500), allowNull: false, defaultValue: "" },
  createdBy: { type: DataTypes.UUID, allowNull: false },
}, { tableName: "supplier_documents", timestamps: true, indexes: [{ fields: ["supplierId", "type"] }] });

export const SupplierEvent = sequelize.define("SupplierEvent", {
  id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
  supplierId: { type: DataTypes.UUID, allowNull: false },
  kind: { type: DataTypes.STRING(40), allowNull: false },
  date: { type: DataTypes.DATEONLY, allowNull: false },
  description: { type: DataTypes.TEXT, allowNull: false },
  scheduleId: { type: DataTypes.STRING(80), allowNull: true },
  snapshot: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
  createdBy: { type: DataTypes.UUID, allowNull: false },
}, { tableName: "supplier_events", timestamps: true, indexes: [{ fields: ["supplierId", "date"] }] });

MasterItem.hasMany(SupplierDocument, { as: "supplierDocuments", foreignKey: "supplierId", onDelete: "RESTRICT" });
SupplierDocument.belongsTo(MasterItem, { as: "supplier", foreignKey: "supplierId" });
MasterItem.hasMany(SupplierEvent, { as: "supplierEvents", foreignKey: "supplierId", onDelete: "RESTRICT" });
SupplierEvent.belongsTo(MasterItem, { as: "supplier", foreignKey: "supplierId" });

export const AppSetting = sequelize.define(
  "AppSetting",
  {
    key: { type: DataTypes.STRING(80), primaryKey: true },
    value: { type: DataTypes.TEXT, allowNull: false, defaultValue: "" },
  },
  { tableName: "app_settings", timestamps: false },
);

export const AccessGroup = sequelize.define("AccessGroup", {
  id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
  name: { type: DataTypes.STRING(100), allowNull: false, unique: true },
  moduleIds: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
}, { tableName: "access_groups", timestamps: false });

export const User = sequelize.define(
  "User",
  {
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
    username: { type: DataTypes.STRING(50), allowNull: false, unique: true },
    name: { type: DataTypes.STRING(120), allowNull: false },
    passwordHash: { type: DataTypes.STRING(100), allowNull: false },
    role: {
      type: DataTypes.STRING(30),
      allowNull: false,
      defaultValue: "user",
      validate: { isIn: [["super", "user_admin", "quality", "user"]] },
    },
    active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    lastLoginAt: { type: DataTypes.DATE, allowNull: true },
  },
  { tableName: "users", timestamps: true },
);

User.belongsTo(AccessGroup, { as: "accessGroup", foreignKey: "accessGroupId", onDelete: "RESTRICT" });

export async function syncDatabase() {
  // Render can briefly overlap two instances during a deploy. Serialize schema
  // initialization in PostgreSQL so both processes cannot CREATE the same type.
  await sequelize.transaction(async (transaction) => {
    await sequelize.query("SELECT pg_advisory_xact_lock(1279345221)", { transaction });
    await sequelize.sync({ transaction });
    await sequelize.query('ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "accessGroupId" UUID REFERENCES "access_groups" ("id") ON DELETE RESTRICT', { transaction });
    await sequelize.query('ALTER TABLE "payroll_employees" ADD COLUMN IF NOT EXISTS "masterItemId" UUID REFERENCES "master_items" ("id") ON DELETE RESTRICT', { transaction });
    await sequelize.query('CREATE UNIQUE INDEX IF NOT EXISTS "payroll_employees_master_item" ON "payroll_employees" ("masterItemId")', { transaction });
    await sequelize.query('CREATE INDEX IF NOT EXISTS "payroll_movements_applied_on" ON "payroll_movements" ("appliedOn", "employeeId") WHERE "voidedAt" IS NULL', { transaction });
    await sequelize.query('CREATE INDEX IF NOT EXISTS "payroll_movements_dates" ON "payroll_movements" ("startDate", "endDate")', { transaction });
  });
}

export const PayrollEmployee = sequelize.define("PayrollEmployee", {
  id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
  document: { type: DataTypes.STRING(30), allowNull: false, unique: true },
  name: { type: DataTypes.STRING(160), allowNull: false }, phone: { type: DataTypes.STRING(30), allowNull: false, defaultValue: "" },
  position: { type: DataTypes.STRING(120), allowNull: false, defaultValue: "" }, hireDate: { type: DataTypes.DATEONLY, allowNull: true },
  shiftStart: { type: DataTypes.STRING(5), allowNull: false, defaultValue: "" }, salary: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
  transportAllowance: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true }, active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  history: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
}, { tableName: "payroll_employees", timestamps: true });

PayrollEmployee.belongsTo(MasterItem, { as: "masterItem", foreignKey: "masterItemId", onDelete: "RESTRICT" });

export const PayrollMovement = sequelize.define("PayrollMovement", {
  id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
  employeeId: { type: DataTypes.UUID, allowNull: false },
  kind: { type: DataTypes.STRING(24), allowNull: false },
  startDate: { type: DataTypes.DATEONLY, allowNull: false },
  endDate: { type: DataTypes.DATEONLY, allowNull: false },
  appliedOn: { type: DataTypes.DATEONLY, allowNull: true },
  amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
  contributionAdjustment: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
  description: { type: DataTypes.STRING(500), allowNull: false },
  reference: { type: DataTypes.STRING(120), allowNull: false, defaultValue: "" },
  createdBy: { type: DataTypes.UUID, allowNull: false },
  updatedBy: { type: DataTypes.UUID, allowNull: false },
  voidedAt: { type: DataTypes.DATE, allowNull: true },
  voidReason: { type: DataTypes.STRING(500), allowNull: true },
}, { tableName: "payroll_movements", timestamps: true });
PayrollMovement.belongsTo(PayrollEmployee, { as: "employee", foreignKey: "employeeId", onDelete: "RESTRICT" });

export const AttendanceMark = sequelize.define("AttendanceMark", {
  id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 }, employeeId: { type: DataTypes.UUID, allowNull: false },
  type: { type: DataTypes.ENUM("E", "SA", "EA", "S"), allowNull: false }, markedAt: { type: DataTypes.DATE, allowNull: false },
  manual: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false }, createdBy: { type: DataTypes.UUID, allowNull: true },
  method: { type: DataTypes.STRING(20), allowNull: false, defaultValue: "legacy" },
  manualReason: { type: DataTypes.STRING(500), allowNull: true }, recognitionScore: { type: DataTypes.DECIMAL(7, 6), allowNull: true },
}, { tableName: "attendance_marks", timestamps: true });

export const BiometricTemplate = sequelize.define("BiometricTemplate", {
  id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 }, employeeId: { type: DataTypes.UUID, allowNull: false },
  encryptedTemplate: { type: DataTypes.BLOB, allowNull: false }, iv: { type: DataTypes.BLOB, allowNull: false }, authTag: { type: DataTypes.BLOB, allowNull: false },
  algorithm: { type: DataTypes.STRING(60), allowNull: false }, keyVersion: { type: DataTypes.STRING(30), allowNull: false }, active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  consentAt: { type: DataTypes.DATE, allowNull: false }, consentTextVersion: { type: DataTypes.STRING(20), allowNull: false }, createdBy: { type: DataTypes.UUID, allowNull: false },
  retiredBy: { type: DataTypes.UUID, allowNull: true }, retiredAt: { type: DataTypes.DATE, allowNull: true }, retireReason: { type: DataTypes.STRING(500), allowNull: true },
}, { tableName: "payroll_biometric_templates", timestamps: true });

export const BiometricAudit = sequelize.define("BiometricAudit", {
  id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 }, action: { type: DataTypes.STRING(40), allowNull: false },
  employeeId: { type: DataTypes.UUID, allowNull: true }, templateId: { type: DataTypes.UUID, allowNull: true }, markId: { type: DataTypes.UUID, allowNull: true },
  actorId: { type: DataTypes.UUID, allowNull: false }, reason: { type: DataTypes.STRING(500), allowNull: true }, metadata: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
}, { tableName: "payroll_biometric_audit", timestamps: true });

export const PayrollDeduction = sequelize.define("PayrollDeduction", {
  id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 }, employeeId: { type: DataTypes.UUID, allowNull: false },
  kind: { type: DataTypes.ENUM("Consumo", "Préstamo", "Adelanto"), allowNull: false }, amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
  date: { type: DataTypes.DATEONLY, allowNull: false }, description: { type: DataTypes.STRING(500), allowNull: false, defaultValue: "" }, createdBy: { type: DataTypes.UUID, allowNull: false },
}, { tableName: "payroll_deductions", timestamps: true });

export const LaborLetter = sequelize.define("LaborLetter", {
  id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 }, employeeId: { type: DataTypes.UUID, allowNull: false },
  kind: { type: DataTypes.ENUM("Certificación laboral", "Llamado de atención", "Aviso de vacaciones", "Autorización de permiso"), allowNull: false },
  detail: { type: DataTypes.TEXT, allowNull: false, defaultValue: "" }, issuedOn: { type: DataTypes.DATEONLY, allowNull: false }, createdBy: { type: DataTypes.UUID, allowNull: false },
}, { tableName: "labor_letters", timestamps: true });

PayrollEmployee.hasMany(AttendanceMark, { as: "marks", foreignKey: "employeeId" });
AttendanceMark.belongsTo(PayrollEmployee, { as: "employee", foreignKey: "employeeId" });
PayrollEmployee.hasMany(BiometricTemplate, { as: "biometricTemplates", foreignKey: "employeeId" });
BiometricTemplate.belongsTo(PayrollEmployee, { as: "employee", foreignKey: "employeeId" });
PayrollEmployee.hasMany(PayrollDeduction, { as: "deductions", foreignKey: "employeeId" });
PayrollDeduction.belongsTo(PayrollEmployee, { as: "employee", foreignKey: "employeeId" });
PayrollEmployee.hasMany(LaborLetter, { as: "letters", foreignKey: "employeeId" });
LaborLetter.belongsTo(PayrollEmployee, { as: "employee", foreignKey: "employeeId" });

export const DispatchProduct = sequelize.define("DispatchProduct", {
  id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
  name: { type: DataTypes.STRING(160), allowNull: false },
  indirectPercentage: { type: DataTypes.DECIMAL(7, 4), allowNull: false, defaultValue: 0 },
  active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  createdBy: { type: DataTypes.UUID, allowNull: false },
  updatedBy: { type: DataTypes.UUID, allowNull: false },
}, {
  tableName: "dispatch_products",
  timestamps: true,
  indexes: [{ fields: ["active", "name"] }],
});

export const DispatchPresentation = sequelize.define("DispatchPresentation", {
  id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
  productId: { type: DataTypes.UUID, allowNull: false },
  name: { type: DataTypes.STRING(120), allowNull: false },
  productionCost: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
  retailPrice: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
  wholesalePrice: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
  active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
}, {
  tableName: "dispatch_presentations",
  timestamps: true,
  indexes: [{ unique: true, fields: ["productId", "name"] }, { fields: ["productId", "active"] }],
});

export const Dispatch = sequelize.define("Dispatch", {
  id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
  dispatchNumber: { type: DataTypes.STRING(40), allowNull: false, unique: true },
  idempotencyKey: { type: DataTypes.STRING(80), allowNull: false, unique: true },
  customerName: { type: DataTypes.STRING(160), allowNull: false, defaultValue: "" },
  saleType: { type: DataTypes.ENUM("retail", "wholesale"), allowNull: false },
  totalAmount: { type: DataTypes.DECIMAL(16, 2), allowNull: false },
  totalCost: { type: DataTypes.DECIMAL(16, 2), allowNull: false },
  status: { type: DataTypes.ENUM("confirmed", "cancelled"), allowNull: false, defaultValue: "confirmed" },
  createdBy: { type: DataTypes.UUID, allowNull: false },
  cancelledBy: { type: DataTypes.UUID, allowNull: true },
  cancelledAt: { type: DataTypes.DATE, allowNull: true },
  cancellationReason: { type: DataTypes.STRING(500), allowNull: true },
}, {
  tableName: "dispatches",
  timestamps: true,
  indexes: [{ fields: ["createdAt", "status"] }, { fields: ["createdBy"] }],
});

export const DispatchItem = sequelize.define("DispatchItem", {
  id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
  dispatchId: { type: DataTypes.UUID, allowNull: false },
  productId: { type: DataTypes.UUID, allowNull: false },
  presentationId: { type: DataTypes.UUID, allowNull: false },
  productNameSnapshot: { type: DataTypes.STRING(160), allowNull: false },
  presentationNameSnapshot: { type: DataTypes.STRING(120), allowNull: false },
  quantity: { type: DataTypes.INTEGER, allowNull: false },
  unitPrice: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
  unitCost: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
  subtotal: { type: DataTypes.DECIMAL(16, 2), allowNull: false },
  totalCost: { type: DataTypes.DECIMAL(16, 2), allowNull: false },
}, { tableName: "dispatch_items", timestamps: true, indexes: [{ fields: ["dispatchId"] }, { fields: ["productId"] }] });

DispatchProduct.hasMany(DispatchPresentation, { as: "presentations", foreignKey: "productId" });
DispatchPresentation.belongsTo(DispatchProduct, { as: "product", foreignKey: "productId" });
Dispatch.hasMany(DispatchItem, { as: "items", foreignKey: "dispatchId" });
DispatchItem.belongsTo(Dispatch, { as: "dispatch", foreignKey: "dispatchId" });
Dispatch.belongsTo(User, { as: "creator", foreignKey: "createdBy" });
