import express from "express";
import cors from "cors";
import bcrypt from "bcryptjs";
import { rateLimit } from "express-rate-limit";
import { Op } from "sequelize";
import { sequelize, syncDatabase, AccessGroup, Document, Format, Record, RecordAttachment, Schedule, CorrectiveAction, ActionEvidence, MasterItem, AppSetting, User, PayrollEmployee, SupplierDocument, SupplierEvent } from "./database.js";
import { accessGroupInclude, authenticate, denyModule, publicUser, requireModuleAccess, requireRoles, signAccessToken } from "./auth.js";
import { ACCESS_MODULES, canManageSavedData, publicAccessGroup, validateAccessGroup } from "./module-access.js";
import { DEFAULT_FORMATS, inferredFormatConfig, MASTER_CATEGORIES, MODULES } from "./modules.js";
import { evaluateBulkRecord, evaluateRecord, parsePagination, recordDateMatchesMonth, traceRecordsSql, validMonth, validateBulkValues, validateFormat, validateRecordTimes, validateRecordValues } from "./domain.js";
import dispatchRoutes from "./dispatch-routes.js";
import payrollRoutes from "./payroll-routes.js";
import { personnelDirectory } from "./personnel-directory.js";
import { validateSupplierDocument, validateSupplierEvent } from "./supplier-domain.js";

const app = express();
const port = Number(process.env.PORT || 3000);
const moduleIds = new Set(MODULES.map(([id]) => id));
const scheduleIntervals = new Set(["Única", "1", "7", "15", "30", "90", "180", "365"]);
const userRoles = new Set(["super", "user_admin", "quality", "user"]);
const manageUsers = requireRoles("super", "user_admin");
const manageSavedData = (req, res, next) => canManageSavedData(req.user)
  ? next()
  : res.status(403).json({ error: "Solo un administrador puede modificar información ya guardada." });
const masterCategoryByField = {
  producto: "productos", area: "areas", punto: "puntos", proveedor: "proveedores",
  cliente: "clientes", equipo: "equipos", responsable: "personal", superficie: "superficies",
  utensilio: "utensilios", tipo_plaga: "tipos_plagas",
};
const actionStates = new Set(["Abierta", "En proceso", "Pendiente de verificación", "Cerrada"]);

function resolvedFormatConfig(moduleId, name, requestedConfig = {}) {
  const normalizedName = String(name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
  if (moduleId === "lyd" && normalizedName.includes("CONCENTRACION")) return { bulkMode: "none", defaultResult: "" };
  const inferred = inferredFormatConfig(moduleId, name);
  return inferred.bulkMode === "none" ? requestedConfig : { ...requestedConfig, ...inferred };
}
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Demasiados intentos de inicio de sesión. Espera 15 minutos e inténtalo de nuevo." },
});
const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

function validatedPdf(raw, required = false) {
  if (!raw) return required ? { error: "Adjunta un archivo PDF." } : { error: "", value: null };
  const name = String(raw.name || "").trim().slice(0, 255);
  const mime = String(raw.mime || "").trim();
  const data = String(raw.data || "");
  if (!name || mime !== "application/pdf" || !data.startsWith("data:application/pdf;base64,") || data.length > 2_100_000) {
    return { error: "El adjunto debe ser un PDF válido de máximo 1,5 MB." };
  }
  return { error: "", value: { name, mime, data } };
}

function validatedPdfs(raw) {
  if (raw == null) return { error: "", value: [] };
  if (!Array.isArray(raw) || raw.length > 10) return { error: "Puedes adjuntar máximo 10 archivos PDF por registro." };
  const files = [];
  for (const attachment of raw) {
    const checked = validatedPdf(attachment, true);
    if (checked.error) return checked;
    files.push(checked.value);
  }
  return { error: "", value: files };
}

const allowedOrigins = (process.env.CORS_ORIGIN || "https://prueba-d-lechonaxdxd.vercel.app,http://localhost:5173,http://127.0.0.1:5173")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
if (process.env.NODE_ENV === "production" && allowedOrigins.includes("*")) {
  throw new Error("CORS_ORIGIN no puede contener * en producción.");
}
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes("*") || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error("El origen no está autorizado para acceder a esta API."));
  },
}));
app.use((req, res, next) => {
  const startedAt = process.hrtime.bigint();
  const originalEnd = res.end;
  res.end = function (...args) {
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    if (!this.headersSent) this.setHeader("Server-Timing", `app;dur=${elapsedMs.toFixed(1)}`);
    if (process.env.LOG_HTTP_TIMING === "true") {
      console.info(`[http] ${req.method} ${req.path} ${this.statusCode} ${elapsedMs.toFixed(1)}ms`);
    }
    return originalEnd.apply(this, args);
  };
  next();
});
const parseBiometricJson = express.json({ limit: "680kb" });
const parseJson = express.json({ limit: "25mb" });
app.use((req, res, next) => {
  const biometric = /^\/api\/payroll\/(?:biometric-reader|biometrics)(?:\/|$)/.test(req.path);
  (biometric ? parseBiometricJson : parseJson)(req, res, next);
});

function requireModule(req, res, next) {
  if (!moduleIds.has(req.params.moduleId)) return res.status(404).json({ error: "Programa no encontrado." });
  if (!req.moduleIds.has(req.params.moduleId)) return denyModule(res);
  next();
}

function requireBodyObject(req, res, next) {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return res.status(400).json({ error: "El cuerpo debe ser un objeto JSON." });
  }
  next();
}

function addDays(date, days) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

async function getProgram(moduleId, includeDocumentData = false, recordMonth = "", includeRecords = true) {
  const documentQuery = {
    where: { moduleId },
    order: [["createdAt", "DESC"]],
  };
  if (!includeDocumentData) documentQuery.attributes = { exclude: ["data"] };
  const recordWhere = { moduleId };
  if (recordMonth) {
    const [year, monthNumber] = recordMonth.split("-").map(Number);
    recordWhere.date = {
      [Op.gte]: `${recordMonth}-01`,
      [Op.lt]: new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10),
    };
  }
  const [documents, formats, records, schedules, actions] = await Promise.all([
    Document.findAll(documentQuery),
    Format.findAll({ where: { moduleId }, order: [["createdAt", "ASC"]] }),
    includeRecords
      ? Record.findAll({
        where: recordWhere,
        attributes: { exclude: ["attachmentData"] },
        include: [{ model: RecordAttachment, as: "attachments", attributes: ["id", "name", "mime", "createdAt"] }],
        order: [["date", "DESC"], ["createdAt", "DESC"]],
      })
      : Promise.resolve([]),
    Schedule.findAll({ where: { moduleId }, order: [["date", "ASC"]] }),
    CorrectiveAction.findAll({ where: { moduleId }, include: [{ model: ActionEvidence, as: "evidences", attributes: { exclude: ["data"] } }], order: [["createdAt", "DESC"]] }),
  ]);
  return { documents, formats, records, schedules, actions };
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function monthOf(date) {
  return String(date || "").slice(0, 7);
}

function validateEquipmentConfig(rawConfig) {
  const config = rawConfig && typeof rawConfig === "object" && !Array.isArray(rawConfig) ? rawConfig : {};
  const type = String(config.type || "").trim();
  const min = config.min === "" || config.min == null ? null : Number(config.min);
  const max = config.max === "" || config.max == null ? null : Number(config.max);
  if (!new Set(["Refrigeración", "Congelación"]).has(type)) {
    return { error: "Selecciona si el equipo es de refrigeración o congelación." };
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) {
    return { error: "El rango del equipo debe tener un mínimo y máximo válidos." };
  }
  const technicalSheet = validatedPdf(config.technicalSheet);
  if (technicalSheet.error) return technicalSheet;
  const serviceHistory = validatedPdf(config.serviceHistory);
  if (serviceHistory.error) return serviceHistory;
  return { error: "", value: { type, min, max, technicalSheet: technicalSheet.value, serviceHistory: serviceHistory.value } };
}

function validateSupplierConfig(rawConfig) {
  const source = rawConfig && typeof rawConfig === "object" && !Array.isArray(rawConfig) ? rawConfig : {};
  const allowedClassifications = new Set(["A", "B", "C", "Crítico"]);
  const value = Object.fromEntries(["classification", "contact", "email", "phone", "nit", "rutExpiry", "chamberExpiry", "nextEvaluation"]
    .map((key) => [key, String(source[key] || "").trim().slice(0, 200)]));
  if (!allowedClassifications.has(value.classification)) return { error: "La clasificación del proveedor no es válida." };
  if (value.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email)) return { error: "El correo del proveedor no es válido." };
  for (const key of ["rutExpiry", "chamberExpiry", "nextEvaluation"]) {
    if (value[key] && !recordDateMatchesMonth(value[key], value[key].slice(0, 7))) return { error: "Una fecha de la ficha del proveedor no es válida." };
  }
  return { error: "", value };
}

function validatePersonnelConfig(value, rawConfig) {
  const source = rawConfig && typeof rawConfig === "object" && !Array.isArray(rawConfig) ? rawConfig : {};
  const name = String(value || "").trim();
  const document = String(source.document || "").trim();
  const salaryText = String(source.salary ?? "").trim();
  const salary = Number(salaryText);
  const shiftStart = String(source.shiftStart || "").trim();
  if (!name || name.length > 160 || !document || document.length > 30) return { error: "Ingresa el nombre completo y una cédula válida." };
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(salaryText) || salary <= 0) return { error: "El sueldo debe ser mayor que cero y tener hasta dos decimales." };
  if (shiftStart && !/^([01]\d|2[0-3]):[0-5]\d$/.test(shiftStart)) return { error: "La hora de turno no es válida." };
  if (source.hireDate && !recordDateMatchesMonth(source.hireDate, String(source.hireDate).slice(0, 7))) return { error: "La fecha de ingreso no es válida." };
  return { error: "", value: {
    document: document.slice(0, 30), name: name.slice(0, 160),
    phone: String(source.phone || "").trim().slice(0, 30), position: String(source.cargo || "").trim().slice(0, 120),
    hireDate: source.hireDate || null, shiftStart, salary,
    transportAllowance: source.transportAllowance !== false, active: source.active !== false,
  } };
}

const personnelHistory = (text, user) => ({ at: new Date().toISOString(), text, by: user.name || user.username });

async function makeReport(ids, month, historical = false) {
  const now = today();
  const alerts = [];
  const rows = [];
  const [year, monthNumber] = month.split("-").map(Number);
  const nextMonth = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10);
  const moduleNames = new Map(MODULES.map(([id, name]) => [id, name]));
  const [records, formats, actions, schedules, documents] = await Promise.all([
    Record.findAll({
      where: { moduleId: { [Op.in]: ids }, ...(historical ? {} : { date: { [Op.gte]: `${month}-01`, [Op.lt]: nextMonth } }) },
      attributes: ["id", "moduleId", "fmt", "date", "resp", "vals", "times", "devs", "obs", "attachmentName"],
      include: [{ model: RecordAttachment, as: "attachments", attributes: ["id", "name", "mime", "createdAt"] }],
    }),
    Format.findAll({ where: { moduleId: { [Op.in]: ids } }, attributes: ["id", "moduleId", "name"] }),
    CorrectiveAction.findAll({
      where: { moduleId: { [Op.in]: ids }, e: { [Op.ne]: "Cerrada" } },
      attributes: ["moduleId", "desc", "due"],
    }),
    Schedule.findAll({
      where: { moduleId: { [Op.in]: ids }, ok: false, date: { [Op.lt]: now } },
      attributes: ["moduleId", "name", "date"],
    }),
    Document.findAll({
      where: { moduleId: { [Op.in]: ids }, rev: { [Op.not]: null, [Op.lt]: now } },
      attributes: ["moduleId", "name", "ver", "rev"],
    }),
  ]);
  const formatNames = new Map(formats.map((format) => [`${format.moduleId}:${format.id}`, format.name]));
  const totals = {
    records: records.length,
    deviations: records.filter((record) => record.devs.length).length,
    openActions: actions.length,
    overdueSchedules: schedules.length,
  };
  records.forEach((record) => {
    const moduleName = moduleNames.get(record.moduleId);
    rows.push({
      id: record.id,
      moduleId: record.moduleId,
      moduleName,
      formatId: record.fmt,
      format: formatNames.get(`${record.moduleId}:${record.fmt}`) || "(formato eliminado)",
      date: record.date,
      responsible: record.resp,
      values: record.vals,
      times: record.times,
      deviations: record.devs,
      observations: record.obs,
      attachmentName: record.attachmentName,
      attachments: record.attachments || [],
    });
  });
  actions.forEach((action) => {
    const overdue = action.due < now;
    alerts.push({
      moduleId: action.moduleId,
      moduleName: moduleNames.get(action.moduleId),
      kind: overdue ? "Acción vencida" : "Acción correctiva pendiente",
      description: `${action.desc} (límite ${action.due})`,
    });
  });
  schedules.forEach((schedule) => {
    alerts.push({ moduleId: schedule.moduleId, moduleName: moduleNames.get(schedule.moduleId), kind: "Actividad vencida", description: `${schedule.name} (${schedule.date})` });
  });
  documents.forEach((document) => {
    alerts.push({ moduleId: document.moduleId, moduleName: moduleNames.get(document.moduleId), kind: "Documento por revisar", description: `${document.name} v${document.ver} (${document.rev})` });
  });
  rows.sort((a, b) => a.date.localeCompare(b.date));
  return {
    month,
    totals: {
      ...totals,
      conformity: totals.records ? Math.round((100 * (totals.records - totals.deviations)) / totals.records) : 100,
    },
    records: rows,
    alerts,
  };
}

async function getLastBackup() {
  const setting = await AppSetting.findByPk("lastBackup");
  return setting?.value || "";
}

app.get("/api/health", asyncRoute(async (_req, res) => {
  await sequelize.authenticate();
  res.json({ status: "ok" });
}));

app.post("/api/auth/login", loginLimiter, requireBodyObject, asyncRoute(async (req, res) => {
  const username = String(req.body.username || "").trim().toLocaleLowerCase("en-US");
  const password = String(req.body.password || "");
  if (!username || !password) return res.status(400).json({ error: "Usuario y contraseña son obligatorios." });

  const user = await User.findOne({ where: { username }, include: [accessGroupInclude] });
  const passwordMatches = user && await bcrypt.compare(password, user.passwordHash);
  if (!passwordMatches || !user.active) {
    return res.status(401).json({ error: "Usuario o contraseña incorrectos." });
  }

  await user.update({ lastLoginAt: new Date() });
  res.json({ token: signAccessToken(user), user: publicUser(user) });
}));

app.use("/api", authenticate);
app.use("/api", payrollRoutes);
app.use("/api", dispatchRoutes);
app.use("/api/masters", requireModuleAccess("mae"));
app.use("/api/backup", requireModuleAccess("bk"));

app.get("/api/auth/me", (req, res) => res.json(publicUser(req.user)));

app.use(["/api/auth/users", "/api/auth/access-groups"], manageUsers);

app.get("/api/auth/access-groups", asyncRoute(async (_req, res) => {
  const groups = await AccessGroup.findAll({ order: [["name", "ASC"]] });
  res.json({ groups: groups.map(publicAccessGroup), modules: ACCESS_MODULES });
}));

app.post("/api/auth/access-groups", requireBodyObject, asyncRoute(async (req, res) => {
  const group = validateAccessGroup(req.body);
  if (group.error) return res.status(400).json({ error: group.error });
  res.status(201).json(publicAccessGroup(await AccessGroup.create(group)));
}));

app.put("/api/auth/access-groups/:id", requireBodyObject, asyncRoute(async (req, res) => {
  const changes = validateAccessGroup(req.body);
  if (changes.error) return res.status(400).json({ error: changes.error });
  const group = await AccessGroup.findByPk(req.params.id);
  if (!group) return res.status(404).json({ error: "Grupo no encontrado." });
  res.json(publicAccessGroup(await group.update(changes)));
}));

app.delete("/api/auth/access-groups/:id", asyncRoute(async (req, res) => {
  const deleted = await AccessGroup.destroy({ where: { id: req.params.id } });
  if (!deleted) return res.status(404).json({ error: "Grupo no encontrado." });
  res.status(204).end();
}));

async function requestedAccessGroup(role, id) {
  if (!["user", "quality"].includes(role) || id == null || id === "") return { accessGroupId: null };
  if (typeof id !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
    return { error: "Selecciona un grupo de acceso válido." };
  }
  const group = await AccessGroup.findByPk(id);
  if (!group) return { error: "El grupo de acceso ya no existe." };
  return { accessGroupId: group.id, group };
}

app.get("/api/auth/users", asyncRoute(async (_req, res) => {
  const users = await User.findAll({
    attributes: ["id", "username", "name", "role", "active", "createdAt", "lastLoginAt", "accessGroupId"],
    order: [["createdAt", "ASC"]],
  });
  res.json(users);
}));

app.post("/api/auth/users", requireBodyObject, asyncRoute(async (req, res) => {
  const username = String(req.body.username || "").trim().toLocaleLowerCase("en-US");
  const name = String(req.body.name || "").trim();
  const password = String(req.body.password || "");
  const role = String(req.body.role || "user");

  if (!/^[a-z0-9._-]{3,50}$/.test(username)) {
    return res.status(400).json({ error: "El usuario debe tener 3–50 caracteres: letras sin tilde, números, punto, guion o guion bajo." });
  }
  if (!name || name.length > 120) return res.status(400).json({ error: "El nombre es obligatorio y no puede superar 120 caracteres." });
  if (password.length < 12) return res.status(400).json({ error: "La contraseña debe tener al menos 12 caracteres." });
  if (!userRoles.has(role)) return res.status(400).json({ error: "El rol indicado no es válido." });
  if (req.user.role !== "super" && !["user", "quality"].includes(role)) {
    return res.status(403).json({ error: "Solo el super administrador puede crear administradores." });
  }

  const existing = await User.findOne({ where: { username } });
  if (existing) return res.status(409).json({ error: "Ya existe una cuenta con ese nombre de usuario." });
  const passwordHash = await bcrypt.hash(password, 12);
  const { accessGroupId, group, error } = await requestedAccessGroup(role, req.body.accessGroupId);
  if (error) return res.status(400).json({ error });
  const user = await User.create({ username, name, passwordHash, role, accessGroupId });
  user.accessGroup = group;
  res.status(201).json(publicUser(user));
}));

app.patch("/api/auth/users/:id/status", requireBodyObject, asyncRoute(async (req, res) => {
  if (typeof req.body.active !== "boolean") {
    return res.status(400).json({ error: "El estado active debe ser verdadero o falso." });
  }
  const user = await User.findByPk(req.params.id);
  if (!user) return res.status(404).json({ error: "Usuario no encontrado." });
  if (user.id === req.user.id && !req.body.active) {
    return res.status(400).json({ error: "No puedes desactivar tu propia cuenta." });
  }
  if (req.user.role !== "super" && !["user", "quality"].includes(user.role)) {
    return res.status(403).json({ error: "Solo el super administrador puede modificar cuentas administrativas." });
  }
  if (!req.body.active && user.role === "super") {
    const activeSuperCount = await User.count({ where: { role: "super", active: true } });
    if (activeSuperCount <= 1) return res.status(409).json({ error: "No se puede desactivar el último super administrador activo." });
  }
  await user.update({ active: req.body.active });
  await user.reload({ include: [accessGroupInclude] });
  res.json(publicUser(user));
}));

app.put("/api/auth/users/:id", requireBodyObject, asyncRoute(async (req, res) => {
  const user = await User.findByPk(req.params.id);
  if (!user) return res.status(404).json({ error: "Usuario no encontrado." });
  if (req.user.role !== "super" && !["user", "quality"].includes(user.role)) return res.status(403).json({ error: "Solo el super administrador puede editar cuentas administrativas." });
  const name = String(req.body.name || "").trim();
  const username = String(req.body.username || "").trim().toLocaleLowerCase("en-US");
  const role = String(req.body.role || user.role);
  const password = String(req.body.password || "");
  if (!/^[a-z0-9._-]{3,50}$/.test(username)) return res.status(400).json({ error: "El usuario no es válido." });
  if (!name || name.length > 120) return res.status(400).json({ error: "El nombre es obligatorio y no puede superar 120 caracteres." });
  if (!userRoles.has(role) || (req.user.role !== "super" && !["user", "quality"].includes(role))) return res.status(403).json({ error: "No puedes asignar ese rol." });
  if (password && password.length < 12) return res.status(400).json({ error: "La nueva contraseña debe tener al menos 12 caracteres." });
  if (user.role === "super" && role !== "super" && await User.count({ where: { role: "super" } }) <= 1) return res.status(409).json({ error: "No se puede cambiar el rol del último super administrador." });
  if (user.id === req.user.id && role !== user.role) return res.status(400).json({ error: "Pide a otro super administrador que cambie tu rol." });
  const groupId = Object.hasOwn(req.body, "accessGroupId") ? req.body.accessGroupId : user.accessGroupId;
  const { accessGroupId, group, error } = await requestedAccessGroup(role, groupId);
  if (error) return res.status(400).json({ error });
  const changes = { name, username, role, accessGroupId };
  if (password) changes.passwordHash = await bcrypt.hash(password, 12);
  await user.update(changes);
  user.accessGroup = group;
  res.json(publicUser(user));
}));

app.delete("/api/auth/users/:id", asyncRoute(async (req, res) => {
  const user = await User.findByPk(req.params.id);
  if (!user) return res.status(404).json({ error: "Usuario no encontrado." });
  if (user.id === req.user.id) return res.status(400).json({ error: "No puedes eliminar tu propia cuenta." });
  if (req.user.role !== "super" && !["user", "quality"].includes(user.role)) return res.status(403).json({ error: "Solo el super administrador puede eliminar cuentas administrativas." });
  if (user.role === "super" && await User.count({ where: { role: "super" } }) <= 1) return res.status(409).json({ error: "No se puede eliminar el último super administrador." });
  await user.destroy();
  res.status(204).end();
}));

function allowedPrograms(req) {
  return MODULES.filter(([id]) => req.moduleIds.has(id)).map(([id, name]) => ({ id, name }));
}

async function bootstrapMasters(formats, programs, canManageMasters) {
  const categories = new Set(canManageMasters ? Object.keys(MASTER_CATEGORIES) : []);
  if (programs.length) categories.add("personal");
  for (const format of formats) {
    if (format.config?.bulkMode === "surfaces") categories.add("superficies");
    for (const field of format.fields) {
      if (Object.hasOwn(masterCategoryByField, field.t)) categories.add(masterCategoryByField[field.t]);
    }
  }
  const includesPersonnel = categories.delete("personal");
  const [rows, personnel] = await Promise.all([
    MasterItem.findAll({
      where: { category: { [Op.in]: [...categories] } },
      order: [["category", "ASC"], ["value", "ASC"]],
    }),
    includesPersonnel ? personnelDirectory() : [],
  ]);
  const masters = Object.fromEntries([...categories].map((category) => [category, []]));
  if (includesPersonnel) masters.personal = personnel;
  for (const item of rows) {
    if (canManageMasters) {
      masters[item.category].push(item);
    } else {
      const { id, value, category, config } = item;
      const entry = { id, value };
      if (category === "equipos") entry.config = { min: config?.min, max: config?.max };
      masters[category].push(entry);
    }
  }
  return masters;
}

app.get("/api/bootstrap", asyncRoute(async (req, res) => {
  const modules = allowedPrograms(req);
  const formats = await Format.findAll({
    where: { moduleId: { [Op.in]: modules.map(({ id }) => id) } },
    attributes: ["id", "moduleId", "name", "fields", "config"],
    order: [["createdAt", "ASC"]],
  });
  const [masters, lastBackup] = await Promise.all([
    bootstrapMasters(formats, modules, req.moduleIds.has("mae")),
    req.moduleIds.has("bk") ? getLastBackup() : "",
  ]);
  res.json({ user: publicUser(req.user), modules, masters, formats, lastBackup });
}));

app.get("/api/modules", (req, res) => res.json(allowedPrograms(req)));

app.get("/api/modules/:moduleId", requireModule, asyncRoute(async (req, res) => {
  const month = String(req.query.month || "");
  if (month && !validMonth(month)) return res.status(400).json({ error: "El mes debe tener el formato AAAA-MM." });
  res.json(await getProgram(req.params.moduleId, false, month, req.query.records !== "0"));
}));

app.get("/api/modules/:moduleId/:resource", requireModule, asyncRoute(async (req, res) => {
  const resources = {
    documents: [Document, "createdAt"],
    formats: [Format, "createdAt"],
    records: [Record, "date"],
    schedules: [Schedule, "date"],
    actions: [CorrectiveAction, "createdAt"],
  };
  const resource = resources[req.params.resource];
  if (!resource) return res.status(404).json({ error: "Recurso no encontrado." });
  const { error, pagination } = parsePagination(req.query);
  if (error) return res.status(400).json({ error });
  const query = {
    where: { moduleId: req.params.moduleId },
    order: req.params.resource === "records"
      ? [["date", "DESC"], ["createdAt", "DESC"], ["id", "DESC"]]
      : [[resource[1], "ASC"], ["id", "ASC"]],
  };
  if (req.params.resource === "documents") query.attributes = { exclude: ["data"] };
  if (req.params.resource === "actions") query.include = [{ model: ActionEvidence, as: "evidences", attributes: { exclude: ["data"] } }];
  if (req.params.resource === "records") {
    query.attributes = { exclude: ["attachmentData"] };
    query.include = [{ model: RecordAttachment, as: "attachments", attributes: ["id", "name", "mime", "createdAt"] }];
    const month = String(req.query.month || "");
    if (month && !validMonth(month)) return res.status(400).json({ error: "El mes debe tener el formato AAAA-MM." });
    if (month) {
      const [year, monthNumber] = month.split("-").map(Number);
      query.where.date = {
        [Op.gte]: `${month}-01`,
        [Op.lt]: new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10),
      };
    }
    const formatId = String(req.query.format || "");
    if (formatId) query.where.fmt = formatId;
  }
  if (pagination) {
    const result = await resource[0].findAndCountAll({
      ...query,
      limit: pagination.pageSize,
      offset: pagination.offset,
    });
    return res.json({
      items: result.rows,
      total: result.count,
      page: pagination.page,
      pageSize: pagination.pageSize,
      pages: Math.ceil(result.count / pagination.pageSize),
    });
  }
  res.json(await resource[0].findAll(query));
}));

app.get("/api/modules/:moduleId/documents/:id", requireModule, asyncRoute(async (req, res) => {
  const document = await Document.findOne({
    where: { id: req.params.id, moduleId: req.params.moduleId },
    attributes: ["id", "file", "data"],
  });
  if (!document) return res.status(404).json({ error: "Documento no encontrado." });
  res.json(document);
}));

app.post("/api/modules/:moduleId/documents", requireModule, requireBodyObject, asyncRoute(async (req, res) => {
  const { name, tipo, ver, rev, file, data } = req.body;
  if (!String(name || "").trim()) return res.status(400).json({ error: "El nombre del documento es obligatorio." });
  if (data && (!String(data).startsWith("data:") || String(data).length > 2_100_000)) {
    return res.status(413).json({ error: "El archivo debe ser válido y pesar máximo 1,5 MB." });
  }
  const document = await Document.create({ moduleId: req.params.moduleId, name: String(name).trim(), tipo, ver, rev: rev || null, file, data });
  const savedDocument = document.toJSON();
  delete savedDocument.data;
  res.status(201).json(savedDocument);
}));

app.delete("/api/modules/:moduleId/documents/:id", requireModule, manageSavedData, asyncRoute(async (req, res) => {
  const count = await Document.destroy({ where: { id: req.params.id, moduleId: req.params.moduleId } });
  if (!count) return res.status(404).json({ error: "Documento no encontrado." });
  res.status(204).end();
}));

app.post("/api/modules/:moduleId/formats", requireModule, requireBodyObject, asyncRoute(async (req, res) => {
  const { name, freq, fields, config = {} } = req.body;
  const effectiveConfig = resolvedFormatConfig(req.params.moduleId, name, config);
  const validationError = validateFormat({ ...req.body, config: effectiveConfig });
  if (validationError) return res.status(400).json({ error: validationError });
  const format = await Format.create({ moduleId: req.params.moduleId, name: String(name).trim(), freq, fields, config: effectiveConfig });
  res.status(201).json(format);
}));

app.put("/api/modules/:moduleId/formats/:id", requireModule, manageSavedData, requireBodyObject, asyncRoute(async (req, res) => {
  const format = await Format.findOne({ where: { id: req.params.id, moduleId: req.params.moduleId } });
  if (!format) return res.status(404).json({ error: "Formato no encontrado." });
  const { name, freq, fields, config = {} } = req.body;
  const effectiveConfig = resolvedFormatConfig(req.params.moduleId, name, config);
  const validationError = validateFormat({ ...req.body, config: effectiveConfig });
  if (validationError) return res.status(400).json({ error: validationError });
  await format.update({ name: String(name).trim(), freq, fields, config: effectiveConfig });
  res.json(format);
}));

app.delete("/api/modules/:moduleId/formats/:id", requireModule, manageSavedData, asyncRoute(async (req, res) => {
  const count = await Format.destroy({ where: { id: req.params.id, moduleId: req.params.moduleId } });
  if (!count) return res.status(404).json({ error: "Formato no encontrado." });
  res.status(204).end();
}));

app.post("/api/modules/:moduleId/records", requireModule, requireBodyObject, asyncRoute(async (req, res) => {
  const { fmt, date, resp = "", obs = "", vals = {}, times = {}, attachment = null, attachments = null } = req.body;
  if (!fmt || !date || !vals || typeof vals !== "object" || Array.isArray(vals)) {
    return res.status(400).json({ error: "Formato, fecha y valores del registro son obligatorios." });
  }
  const recordDate = String(date);
  const month = String(req.body.month || recordDate.slice(0, 7));
  if (!recordDateMatchesMonth(recordDate, month)) {
    return res.status(400).json({ error: "La fecha del registro debe pertenecer al mes seleccionado." });
  }
  const format = await Format.findOne({ where: { id: fmt, moduleId: req.params.moduleId } });
  if (!format) return res.status(400).json({ error: "El formato indicado no existe en este programa." });
  if ((attachment || attachments?.length) && !format.config?.allowAttachment) return res.status(400).json({ error: "Este formato no admite adjuntos." });
  const checkedAttachments = validatedPdfs(attachments ?? (attachment ? [attachment] : []));
  if (checkedAttachments.error) return res.status(400).json({ error: checkedAttachments.error });
  const timeValidationError = validateRecordTimes(format, times);
  if (timeValidationError) return res.status(400).json({ error: timeValidationError });
  const bulkValidationError = validateBulkValues(format, vals);
  if (bulkValidationError) return res.status(400).json({ error: bulkValidationError });
  const valueValidationError = validateRecordValues(format, vals);
  if (valueValidationError) return res.status(400).json({ error: valueValidationError });
  const bulkMode = format.config?.bulkMode || "none";
  if (bulkMode !== "none") {
    const category = bulkMode === "personnel" ? "personal" : "superficies";
    const submittedItems = vals.__bulk.items;
    const submittedIds = new Set(submittedItems.map((item) => item.masterId));
    const masterRows = category === "personal"
      ? (await personnelDirectory()).filter((item) => submittedIds.has(item.id))
      : await MasterItem.findAll({ where: { category, id: { [Op.in]: [...submittedIds] } } });
    const mastersById = new Map(masterRows.map((item) => [item.id, item]));
    if (mastersById.size !== submittedItems.length) return res.status(400).json({ error: "Uno o más elementos del maestro ya no existen." });
    if (bulkMode === "surfaces") {
      const surfaceCount = await MasterItem.count({ where: { category: "superficies" } });
      if (surfaceCount !== submittedItems.length) return res.status(400).json({ error: "Debes revisar todas las superficies registradas." });
    }
    vals.__bulk.items = submittedItems.map((item) => ({
      masterId: item.masterId,
      masterName: mastersById.get(item.masterId).value,
      ...(bulkMode === "personnel" ? { results: item.results } : { result: item.result }),
    }));
  }
  let dynamicRanges = {};
  const equipmentField = format.fields.find((field) => field.t === "equipo");
  const equipmentValue = equipmentField ? vals[equipmentField.n] : "";
  if (req.params.moduleId === "temp" && equipmentValue) {
    const equipment = await MasterItem.findOne({ where: { category: "equipos", value: String(equipmentValue) } });
    const min = equipment?.config?.min;
    const max = equipment?.config?.max;
    if (min !== "" && min != null && max !== "" && max != null) {
      const temperatureField = format.fields.find((field) => field.t === "num" && field.n.toLocaleLowerCase("es").includes("temperatura"));
      if (temperatureField) dynamicRanges[temperatureField.n] = {
        min,
        max,
        label: `${equipment.value} (${equipment.config.type || "equipo"})`,
      };
    }
  }
  const devs = [...evaluateRecord(format, vals, dynamicRanges), ...evaluateBulkRecord(format, vals)];
  const result = await sequelize.transaction(async (transaction) => {
    const record = await Record.create({
      moduleId: req.params.moduleId, fmt, date, resp, obs, vals, times, devs,
      attachmentName: checkedAttachments.value[0]?.name || null,
      attachmentMime: checkedAttachments.value[0]?.mime || null,
      attachmentData: checkedAttachments.value[0]?.data || null,
    }, { transaction });
    const savedAttachments = await Promise.all(checkedAttachments.value.map((file) => RecordAttachment.create({
      recordId: record.id, name: file.name, mime: file.mime, data: file.data,
    }, { transaction })));
    let action = null;
    if (devs.length) {
      action = await CorrectiveAction.create({
        moduleId: req.params.moduleId,
        desc: `${format.name} (${date}): ${devs.join("; ")}`,
        resp,
        due: addDays(date, 3),
        e: "Abierta",
        cierre: "",
        rec: record.id,
      }, { transaction });
    }
    return { record, attachments: savedAttachments.map(({ id, name, mime, createdAt }) => ({ id, name, mime, createdAt })), action };
  });
  res.status(201).json(result);
}));

app.get("/api/modules/:moduleId/records/:id/attachment", requireModule, asyncRoute(async (req, res) => {
  const record = await Record.findOne({ where: { id: req.params.id, moduleId: req.params.moduleId }, attributes: ["id", "attachmentName", "attachmentMime", "attachmentData"] });
  if (!record || !record.attachmentData) return res.status(404).json({ error: "El registro no tiene adjunto." });
  res.json({ name: record.attachmentName, mime: record.attachmentMime, data: record.attachmentData });
}));

app.get("/api/modules/:moduleId/records/:recordId/attachments/:id", requireModule, asyncRoute(async (req, res) => {
  const record = await Record.findOne({ where: { id: req.params.recordId, moduleId: req.params.moduleId }, attributes: ["id"] });
  if (!record) return res.status(404).json({ error: "Registro no encontrado." });
  const file = await RecordAttachment.findOne({ where: { id: req.params.id, recordId: record.id } });
  if (!file) return res.status(404).json({ error: "Adjunto no encontrado." });
  res.json({ name: file.name, mime: file.mime, data: file.data });
}));

app.delete("/api/modules/:moduleId/records/:id", requireModule, manageSavedData, asyncRoute(async (req, res) => {
  const count = await Record.destroy({ where: { id: req.params.id, moduleId: req.params.moduleId } });
  if (!count) return res.status(404).json({ error: "Registro no encontrado." });
  res.status(204).end();
}));

app.post("/api/modules/:moduleId/schedules", requireModule, requireBodyObject, asyncRoute(async (req, res) => {
  const { name, date, rep = "Única", resp = "" } = req.body;
  if (!String(name || "").trim() || !date) return res.status(400).json({ error: "Actividad y fecha son obligatorias." });
  if (!scheduleIntervals.has(String(rep))) return res.status(400).json({ error: "La repetición indicada no es válida." });
  res.status(201).json(await Schedule.create({ moduleId: req.params.moduleId, name: String(name).trim(), date, rep, resp }));
}));

app.post("/api/modules/:moduleId/schedules/:id/complete", requireModule, manageSavedData, asyncRoute(async (req, res) => {
  const result = await sequelize.transaction(async (transaction) => {
    const schedule = await Schedule.findOne({ where: { id: req.params.id, moduleId: req.params.moduleId }, transaction });
    if (!schedule) return null;
    await schedule.update({ ok: true, doneOn: today() }, { transaction });
    let next = null;
    const interval = Number(schedule.rep);
    if (schedule.rep !== "Única" && Number.isInteger(interval) && interval > 0) {
      next = await Schedule.create({
        moduleId: schedule.moduleId,
        name: schedule.name,
        date: addDays(schedule.date, interval),
        rep: schedule.rep,
        resp: schedule.resp,
        ok: false,
      }, { transaction });
    }
    return { schedule, next };
  });
  if (!result) return res.status(404).json({ error: "Actividad no encontrada." });
  res.json(result);
}));

app.delete("/api/modules/:moduleId/schedules/:id", requireModule, manageSavedData, asyncRoute(async (req, res) => {
  const count = await Schedule.destroy({ where: { id: req.params.id, moduleId: req.params.moduleId } });
  if (!count) return res.status(404).json({ error: "Actividad no encontrada." });
  res.status(204).end();
}));

app.post("/api/modules/:moduleId/actions", requireModule, requireBodyObject, asyncRoute(async (req, res) => {
  const { desc, resp = "", due } = req.body;
  if (!String(desc || "").trim() || !due) return res.status(400).json({ error: "Descripción y fecha límite son obligatorias." });
  res.status(201).json(await CorrectiveAction.create({
    moduleId: req.params.moduleId, desc: String(desc).trim(), resp, due, e: "Abierta", cierre: "",
  }));
}));

app.post("/api/modules/:moduleId/actions/:id/close", requireModule, manageSavedData, requireBodyObject, asyncRoute(async (req, res) => {
  const action = await CorrectiveAction.findOne({ where: { id: req.params.id, moduleId: req.params.moduleId, e: "Abierta" } });
  if (!action) return res.status(404).json({ error: "Acción abierta no encontrada." });
  const detail = String(req.body.cierre || "").trim();
  const closedBy = String(req.body.closedBy || "").trim();
  const evidenceCount = await ActionEvidence.count({ where: { actionId: action.id } });
  if (![action.correction, action.cause, action.actionPlan, detail, closedBy].every(Boolean) || (!action.evidence && evidenceCount === 0)) {
    return res.status(400).json({ error: "Completa la gestión y la verificación antes de cerrar la acción." });
  }
  await action.update({ e: "Cerrada", verification: detail, closedBy, closedOn: today(), cierre: `${detail} (${today()})` });
  res.json(action);
}));

app.put("/api/modules/:moduleId/actions/:id", requireModule, manageSavedData, requireBodyObject, asyncRoute(async (req, res) => {
  const action = await CorrectiveAction.findOne({ where: { id: req.params.id, moduleId: req.params.moduleId } });
  if (!action) return res.status(404).json({ error: "Acción correctiva no encontrada." });
  const next = {
    correction: String(req.body.correction ?? action.correction ?? "").trim(),
    cause: String(req.body.cause ?? action.cause ?? "").trim(),
    actionPlan: String(req.body.actionPlan ?? action.actionPlan ?? "").trim(),
    evidence: String(req.body.evidence ?? action.evidence ?? "").trim(),
    verification: String(req.body.verification ?? action.verification ?? "").trim(),
    closedBy: String(req.body.closedBy ?? action.closedBy ?? "").trim(),
    resp: String(req.body.resp ?? action.resp ?? "").trim(),
    due: String(req.body.due ?? action.due),
    e: String(req.body.e ?? action.e),
  };
  if (!actionStates.has(next.e)) return res.status(400).json({ error: "El estado de la acción no es válido." });
  if (!recordDateMatchesMonth(next.due, next.due.slice(0, 7))) {
    return res.status(400).json({ error: "La fecha límite no es válida." });
  }
  if (next.e === "Cerrada") {
    const evidenceCount = await ActionEvidence.count({ where: { actionId: action.id } });
    const required = [next.correction, next.cause, next.actionPlan, next.verification, next.closedBy];
    if (required.some((value) => !value) || (!next.evidence && evidenceCount === 0)) {
      return res.status(400).json({ error: "Para cerrar debes completar corrección, causa, plan, evidencia, verificación y responsable del cierre." });
    }
    next.closedOn = today();
    next.cierre = `${next.verification} (${next.closedOn})`;
  } else {
    next.closedOn = null;
    next.cierre = "";
  }
  await action.update(next);
  res.json(action);
}));

const evidenceTypes = new Set(["Documento", "Fotografía", "Registro", "Orden de trabajo", "Otro"]);

app.post("/api/modules/:moduleId/actions/:id/evidences", requireModule, requireBodyObject, asyncRoute(async (req, res) => {
  const action = await CorrectiveAction.findOne({ where: { id: req.params.id, moduleId: req.params.moduleId } });
  if (!action) return res.status(404).json({ error: "Acción correctiva no encontrada." });
  const type = String(req.body.type || "").trim();
  const description = String(req.body.description || "").trim();
  const fileName = String(req.body.fileName || "").trim().slice(0, 255);
  const mimeType = String(req.body.mimeType || "application/octet-stream").trim().slice(0, 120);
  const data = String(req.body.data || "");
  if (!evidenceTypes.has(type)) return res.status(400).json({ error: "El tipo de evidencia no es válido." });
  if (!description) return res.status(400).json({ error: "La descripción de la evidencia es obligatoria." });
  if (!fileName || !data.startsWith("data:") || data.length > 2_100_000) return res.status(413).json({ error: "Adjunta un archivo o fotografía válido de máximo 1,5 MB." });
  const evidence = await ActionEvidence.create({ actionId: action.id, type, description: description.slice(0, 500), fileName, mimeType, data });
  const result = evidence.toJSON(); delete result.data;
  res.status(201).json(result);
}));

app.get("/api/modules/:moduleId/actions/:actionId/evidences/:id", requireModule, asyncRoute(async (req, res) => {
  const action = await CorrectiveAction.findOne({ where: { id: req.params.actionId, moduleId: req.params.moduleId } });
  if (!action) return res.status(404).json({ error: "Acción correctiva no encontrada." });
  const evidence = await ActionEvidence.findOne({ where: { id: req.params.id, actionId: action.id } });
  if (!evidence) return res.status(404).json({ error: "Evidencia no encontrada." });
  res.json(evidence);
}));

app.delete("/api/modules/:moduleId/actions/:actionId/evidences/:id", requireModule, manageSavedData, asyncRoute(async (req, res) => {
  const action = await CorrectiveAction.findOne({ where: { id: req.params.actionId, moduleId: req.params.moduleId } });
  if (!action) return res.status(404).json({ error: "Acción correctiva no encontrada." });
  const count = await ActionEvidence.destroy({ where: { id: req.params.id, actionId: action.id } });
  if (!count) return res.status(404).json({ error: "Evidencia no encontrada." });
  res.status(204).end();
}));

app.delete("/api/modules/:moduleId/actions/:id", requireModule, manageSavedData, asyncRoute(async (req, res) => {
  const count = await CorrectiveAction.destroy({ where: { id: req.params.id, moduleId: req.params.moduleId } });
  if (!count) return res.status(404).json({ error: "Acción no encontrada." });
  res.status(204).end();
}));

app.get("/api/masters", asyncRoute(async (_req, res) => {
  const entries = await Promise.all(Object.keys(MASTER_CATEGORIES).map(async (category) => [
    category,
    category === "personal" ? await personnelDirectory() : await MasterItem.findAll({ where: { category }, order: [["value", "ASC"]] }),
  ]));
  res.json(Object.fromEntries(entries));
}));

app.post("/api/masters/:category", requireBodyObject, asyncRoute(async (req, res) => {
  const { category } = req.params;
  const value = String(req.body.value || "").trim();
  if (!Object.hasOwn(MASTER_CATEGORIES, category)) return res.status(404).json({ error: "Tipo de maestro no encontrado." });
  if (!value) return res.status(400).json({ error: "El valor es obligatorio." });
  if (category === "personal") {
    const parsed = validatePersonnelConfig(value, req.body.config);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const result = await sequelize.transaction(async (transaction) => {
      const item = await MasterItem.create({ category, value: parsed.value.name, config: { cargo: parsed.value.position } }, { transaction });
      const employee = await PayrollEmployee.create({ ...parsed.value, masterItemId: item.id, history: [personnelHistory("Persona creada desde Maestros", req.user)] }, { transaction });
      return { ...item.toJSON(), config: { ...req.body.config, employeeId: employee.id } };
    });
    return res.status(201).json(result);
  }
  const productSheet = category === "productos" ? validatedPdf(req.body.config?.technicalSheet) : null;
  if (productSheet?.error) return res.status(400).json({ error: productSheet.error });
  const config = category === "equipos" ? validateEquipmentConfig(req.body.config) : category === "proveedores" ? validateSupplierConfig(req.body.config) : category === "productos" ? { error: "", value: { technicalSheet: productSheet.value } } : { error: "", value: {} };
  if (config.error) return res.status(400).json({ error: config.error });
  const [item, created] = await MasterItem.findOrCreate({ where: { category, value }, defaults: { category, value, config: config.value } });
  res.status(created ? 201 : 200).json(item);
}));

app.put("/api/masters/:category/:id", manageSavedData, requireBodyObject, asyncRoute(async (req, res) => {
  if (!new Set(["equipos", "proveedores", "productos", "personal"]).has(req.params.category)) return res.status(400).json({ error: "Este maestro no admite configuración." });
  const item = await MasterItem.findOne({ where: { id: req.params.id, category: req.params.category } });
  if (!item) return res.status(404).json({ error: "Elemento maestro no encontrado." });
  if (req.params.category === "personal") {
    const parsed = validatePersonnelConfig(req.body.value || item.value, req.body.config);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const employee = await sequelize.transaction(async (transaction) => {
      const current = await PayrollEmployee.findOne({ where: { masterItemId: item.id }, transaction, lock: transaction.LOCK.UPDATE });
      if (!current) return null;
      const { document: _document, ...changes } = parsed.value;
      await item.update({ value: changes.name, config: { cargo: changes.position } }, { transaction });
      return current.update({ ...changes, history: [...current.history, personnelHistory("Ficha actualizada desde Maestros", req.user)] }, { transaction });
    });
    if (!employee) return res.status(409).json({ error: "La persona aún no está vinculada con Nómina." });
    return res.json({ ...item.toJSON(), value: employee.name, config: { ...req.body.config, employeeId: employee.id, document: employee.document } });
  }
  const productSheet = req.params.category === "productos" ? validatedPdf(req.body.config?.technicalSheet) : null;
  const config = req.params.category === "equipos" ? validateEquipmentConfig(req.body.config) : req.params.category === "proveedores" ? validateSupplierConfig(req.body.config) : productSheet?.error ? productSheet : { error: "", value: { technicalSheet: productSheet.value } };
  if (config.error) return res.status(400).json({ error: config.error });
  if (req.params.category === "proveedores" && JSON.stringify(item.config) !== JSON.stringify(config.value)) {
    await SupplierEvent.create({ supplierId: item.id, kind: "Actualización anual", date: today(), description: "Actualización de datos de identificación, contacto o vigencias.", snapshot: item.config || {}, createdBy: req.user.id });
  }
  await item.update({ config: config.value });
  res.json(item);
}));

app.get("/api/masters/proveedores/:id/profile", asyncRoute(async (req, res) => {
  const supplier = await MasterItem.findOne({ where: { id: req.params.id, category: "proveedores" } });
  if (!supplier) return res.status(404).json({ error: "Proveedor no encontrado." });
  const [documents, events, schedules] = await Promise.all([
    SupplierDocument.findAll({ where: { supplierId: supplier.id }, attributes: { exclude: ["data"] }, order: [["createdAt", "DESC"]] }),
    SupplierEvent.findAll({ where: { supplierId: supplier.id }, order: [["date", "DESC"], ["createdAt", "DESC"]] }),
    Schedule.findAll({ where: { moduleId: { [Op.in]: [...req.moduleIds] } }, attributes: ["id", "moduleId", "name", "date", "ok"], order: [["date", "DESC"]], limit: 200 }),
  ]);
  res.json({ supplier, documents, events, schedules });
}));

app.post("/api/masters/proveedores/:id/documents", requireBodyObject, asyncRoute(async (req, res) => {
  const supplier = await MasterItem.findOne({ where: { id: req.params.id, category: "proveedores" }, attributes: ["id"] });
  if (!supplier) return res.status(404).json({ error: "Proveedor no encontrado." });
  const parsed = validateSupplierDocument(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const document = await SupplierDocument.create({ supplierId: supplier.id, ...parsed.value, createdBy: req.user.id });
  const result = document.toJSON(); delete result.data;
  res.status(201).json(result);
}));

app.get("/api/masters/proveedores/:supplierId/documents/:id", asyncRoute(async (req, res) => {
  const document = await SupplierDocument.findOne({ where: { id: req.params.id, supplierId: req.params.supplierId } });
  if (!document) return res.status(404).json({ error: "Documento no encontrado." });
  res.json({ fileName: document.fileName, mimeType: document.mimeType, data: document.data });
}));

app.delete("/api/masters/proveedores/:supplierId/documents/:id", manageSavedData, asyncRoute(async (req, res) => {
  const count = await SupplierDocument.destroy({ where: { id: req.params.id, supplierId: req.params.supplierId } });
  if (!count) return res.status(404).json({ error: "Documento no encontrado." });
  res.status(204).end();
}));

app.post("/api/masters/proveedores/:id/events", requireBodyObject, asyncRoute(async (req, res) => {
  const supplier = await MasterItem.findOne({ where: { id: req.params.id, category: "proveedores" }, attributes: ["id"] });
  if (!supplier) return res.status(404).json({ error: "Proveedor no encontrado." });
  const parsed = validateSupplierEvent(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  if (parsed.value.scheduleId && !await Schedule.findByPk(parsed.value.scheduleId, { attributes: ["id"] })) return res.status(400).json({ error: "La actividad de cronograma indicada no existe." });
  res.status(201).json(await SupplierEvent.create({ supplierId: supplier.id, ...parsed.value, snapshot: {}, createdBy: req.user.id }));
}));

app.delete("/api/masters/proveedores/:supplierId/events/:id", manageSavedData, asyncRoute(async (req, res) => {
  const count = await SupplierEvent.destroy({ where: { id: req.params.id, supplierId: req.params.supplierId } });
  if (!count) return res.status(404).json({ error: "Evento no encontrado." });
  res.status(204).end();
}));

app.delete("/api/masters/:category/:id", manageSavedData, asyncRoute(async (req, res) => {
  if (!Object.hasOwn(MASTER_CATEGORIES, req.params.category)) return res.status(404).json({ error: "Tipo de maestro no encontrado." });
  const count = await MasterItem.destroy({ where: { id: req.params.id, category: req.params.category } });
  if (!count) return res.status(404).json({ error: "Elemento maestro no encontrado." });
  res.status(204).end();
}));

app.get("/api/reports", asyncRoute(async (req, res) => {
  const month = String(req.query.month || today().slice(0, 7));
  if (!validMonth(month)) return res.status(400).json({ error: "El mes debe tener el formato AAAA-MM." });
  const ids = req.query.module ? [String(req.query.module)] : allowedPrograms(req).map(({ id }) => id);
  if (ids.some((id) => !moduleIds.has(id))) return res.status(400).json({ error: "Programa no encontrado." });
  if (ids.some((id) => !req.moduleIds.has(id))) return denyModule(res);
  res.json(await makeReport(ids, month, req.query.history === "1"));
}));

app.get("/api/trace", requireModuleAccess("traz"), asyncRoute(async (req, res) => {
  const lot = String(req.query.lot || "").trim().toLocaleLowerCase();
  if (!lot) return res.json({ lot: "", results: [] });
  const permittedIds = allowedPrograms(req).map(({ id }) => id);
  const [records, formats] = await Promise.all([
    sequelize.query(traceRecordsSql(), { bind: { lot, moduleIds: permittedIds }, model: Record, mapToModel: true }),
    Format.findAll({ where: { moduleId: { [Op.in]: permittedIds } }, attributes: ["id", "moduleId", "name"] }),
  ]);
  const formatNames = new Map(formats.map((format) => [`${format.moduleId}:${format.id}`, format.name]));
  res.json({
    lot,
    results: records.map((record) => ({
      ...record.toJSON(),
      formatName: formatNames.get(`${record.moduleId}:${record.fmt}`) || "(formato eliminado)",
      moduleName: MODULES.find(([id]) => id === record.moduleId)?.[1],
    })),
  });
}));

async function exportBackup(req, month) {
  const programs = {};
  for (const { id: moduleId } of allowedPrograms(req)) {
    const data = await getProgram(moduleId, true);
    programs[moduleId] = {
      docs: data.documents.map((item) => item.toJSON()),
      formats: data.formats.map((item) => item.toJSON()),
      records: data.records
        .filter((item) => !month || monthOf(item.date) === month)
        .map((item) => item.toJSON()),
      sched: data.schedules.map((item) => item.toJSON()),
      acts: data.actions.map((item) => item.toJSON()),
    };
  }
  const categories = req.moduleIds.has("mae") ? Object.keys(MASTER_CATEGORIES) : [];
  const masterRows = categories.length ? await MasterItem.findAll() : [];
  const mae = Object.fromEntries(categories.map((category) => [
    category, masterRows.filter((item) => item.category === category).map((item) => item.value),
  ]));
  if (categories.includes("personal")) mae.personal = (await personnelDirectory()).map((item) => item.value);
  return { mods: programs, mae, lastBackup: await getLastBackup() };
}

app.get("/api/backup", asyncRoute(async (req, res) => {
  const month = req.query.month ? String(req.query.month) : "";
  if (month && !validMonth(month)) return res.status(400).json({ error: "El mes debe tener el formato AAAA-MM." });
  await AppSetting.upsert({ key: "lastBackup", value: today() });
  const backup = await exportBackup(req, month);
  backup.lastBackup = today();
  res.json(backup);
}));

app.use((error, req, res, _next) => {
  if (error.name === "SequelizeForeignKeyConstraintError" && error.index === "users_accessGroupId_fkey") {
    const message = req.method === "DELETE"
      ? "Reasigna las cuentas de este grupo antes de eliminarlo."
      : "El grupo de acceso ya no existe.";
    return res.status(409).json({ error: message });
  }
  if (error.name === "SequelizeForeignKeyConstraintError" && error.index === "payroll_employees_masterItemId_fkey") {
    return res.status(409).json({ error: "El registro del maestro está vinculado a Nómina o ya no existe." });
  }
  if (error.status === 413) return res.status(413).json({ error: "El tamaño de la solicitud supera el límite." });
  if (error.type === "entity.parse.failed") return res.status(400).json({ error: "El cuerpo JSON no es válido." });
  if ([400, 404, 409, 503].includes(error.status)) {
    return res.status(error.status).json({ error: error.message, ...(error.code === "FACE_ABSENT" && { code: error.code }) });
  }
  console.error(error);
  if (error.name === "SequelizeUniqueConstraintError") {
    return res.status(409).json({ error: "Ya existe un elemento con esos datos." });
  }
  if (error.name === "SequelizeValidationError") {
    return res.status(400).json({ error: "Los datos enviados no son válidos." });
  }
  if (error.name === "SequelizeDatabaseError" && error.original?.code === "22P02") {
    return res.status(400).json({ error: "La solicitud contiene un identificador o valor no válido." });
  }
  res.status(500).json({ error: "Error interno del servidor." });
});

async function start() {
  if (!process.env.JWT_SECRET || Buffer.byteLength(process.env.JWT_SECRET) < 32) {
    throw new Error("JWT_SECRET es obligatorio y debe tener al menos 32 bytes. Ejecuta npm run create-users para generar uno localmente.");
  }
  await sequelize.authenticate();
  await syncDatabase();
  // Sequelize checks and creates model indexes in separate statements. During a
  // rolling deploy two instances can race between those operations, so payroll
  // indexes are created explicitly and idempotently after the tables exist.
  await sequelize.query('CREATE INDEX IF NOT EXISTS "payroll_employees_active_name" ON "payroll_employees" ("active", "name")');
  await sequelize.query('CREATE INDEX IF NOT EXISTS "attendance_marks_employee_id_marked_at" ON "attendance_marks" ("employeeId", "markedAt")');
  await sequelize.query('CREATE INDEX IF NOT EXISTS "payroll_deductions_employee_id_date" ON "payroll_deductions" ("employeeId", "date")');
  await sequelize.query('CREATE INDEX IF NOT EXISTS "labor_letters_employee_id_issued_on" ON "labor_letters" ("employeeId", "issuedOn")');
  await sequelize.query('ALTER TABLE "formats" ADD COLUMN IF NOT EXISTS "config" JSONB NOT NULL DEFAULT \'{}\'::jsonb');
  await sequelize.query('ALTER TABLE "records" ADD COLUMN IF NOT EXISTS "times" JSONB NOT NULL DEFAULT \'{}\'::jsonb');
  await sequelize.query('ALTER TABLE "records" ADD COLUMN IF NOT EXISTS "attachmentName" VARCHAR(255)');
  await sequelize.query('ALTER TABLE "records" ADD COLUMN IF NOT EXISTS "attachmentMime" VARCHAR(120)');
  await sequelize.query('ALTER TABLE "records" ADD COLUMN IF NOT EXISTS "attachmentData" TEXT');
  await sequelize.query('ALTER TABLE "master_items" ADD COLUMN IF NOT EXISTS "config" JSONB NOT NULL DEFAULT \'{}\'::jsonb');
  await sequelize.query('ALTER TABLE "corrective_actions" ADD COLUMN IF NOT EXISTS "correction" TEXT NOT NULL DEFAULT \'\'');
  await sequelize.query('ALTER TABLE "corrective_actions" ADD COLUMN IF NOT EXISTS "cause" TEXT NOT NULL DEFAULT \'\'');
  await sequelize.query('ALTER TABLE "corrective_actions" ADD COLUMN IF NOT EXISTS "actionPlan" TEXT NOT NULL DEFAULT \'\'');
  await sequelize.query('ALTER TABLE "corrective_actions" ADD COLUMN IF NOT EXISTS "evidence" TEXT NOT NULL DEFAULT \'\'');
  await sequelize.query('ALTER TABLE "corrective_actions" ADD COLUMN IF NOT EXISTS "verification" TEXT NOT NULL DEFAULT \'\'');
  await sequelize.query('ALTER TABLE "corrective_actions" ADD COLUMN IF NOT EXISTS "closedBy" VARCHAR(160) NOT NULL DEFAULT \'\'');
  await sequelize.query('ALTER TABLE "corrective_actions" ADD COLUMN IF NOT EXISTS "closedOn" DATE');
  await sequelize.query('ALTER TABLE "corrective_actions" ALTER COLUMN "e" TYPE VARCHAR(40)');
  for (const value of ["Cucarachas", "Hormigas", "Roedores", "Voladores", "Insectos"]) {
    await MasterItem.findOrCreate({ where: { category: "tipos_plagas", value }, defaults: { category: "tipos_plagas", value, config: {} } });
  }
  for (const [moduleId, formats] of Object.entries(DEFAULT_FORMATS)) {
    for (const format of formats) {
      await Format.findOrCreate({
        where: { moduleId, id: format.id },
        defaults: { moduleId, ...format },
      });
    }
  }
  const configurableFormats = await Format.findAll({ where: { moduleId: { [Op.in]: ["bpm", "lyd"] } } });
  for (const format of configurableFormats) {
    const config = resolvedFormatConfig(format.moduleId, format.name, format.config || {});
    if (JSON.stringify(config) !== JSON.stringify(format.config || {})) await format.update({ config });
  }
  app.listen(port, () => console.log(`API lista en http://localhost:${port}`));
}

start().catch((error) => {
  console.error("No fue posible iniciar la API. Verifica DATABASE_URL y el acceso a Neon.", error);
  process.exitCode = 1;
});
