import { Router } from "express";
import { Op } from "sequelize";
import { requireModuleAccess } from "./auth.js";
import { Dispatch, DispatchItem, DispatchPresentation, DispatchProduct, Format, Record, User, sequelize } from "./database.js";
import { centsToMoney, moneyToCents, periodRange, totalUnitCostCents, validateDispatchInput } from "./dispatch-domain.js";

const router = Router();
const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
router.use(["/dispatch-products", "/dispatch-presentations", "/dispatches", "/dispatch-analytics"], requireModuleAccess("dispatch-control"));
const productInclude = { model: DispatchPresentation, as: "presentations", required: false };
const cleanText = (value, max) => String(value || "").trim().slice(0, max);
const productJson = (product) => {
  const json = product.toJSON();
  return {
    id: json.id, name: json.name, active: json.active,
    indirectPercentage: json.indirectPercentage,
    presentations: (json.presentations || []).map((item) => ({
      id: item.id, name: item.name, active: item.active, retailPrice: item.retailPrice,
      wholesalePrice: item.wholesalePrice,
      productionCost: item.productionCost,
    })),
  };
};

router.get("/dispatch-products", asyncRoute(async (req, res) => {
  const includeInactive = req.query.includeInactive === "true";
  const products = await DispatchProduct.findAll({
    where: includeInactive ? {} : { active: true },
    include: [{ ...productInclude, where: includeInactive ? undefined : { active: true } }],
    order: [["name", "ASC"], [{ model: DispatchPresentation, as: "presentations" }, "name", "ASC"]],
  });
  res.json(products.map((product) => productJson(product)));
}));

router.post("/dispatch-products", asyncRoute(async (req, res) => {
  const name = cleanText(req.body.name, 160);
  const indirectPercentage = Number(req.body.indirectPercentage);
  if (!name || !Number.isFinite(indirectPercentage) || indirectPercentage < 0 || indirectPercentage > 1000) return res.status(400).json({ error: "Invalid product data." });
  const presentations = Array.isArray(req.body.presentations) ? req.body.presentations : [];
  if (presentations.length > 50) return res.status(400).json({ error: "A product cannot have more than 50 presentations." });
  const normalized = presentations.map((item) => ({
    name: cleanText(item.name, 120), productionCost: moneyToCents(item.productionCost),
    retailPrice: moneyToCents(item.retailPrice), wholesalePrice: moneyToCents(item.wholesalePrice ?? 0),
    active: item.active !== false,
  }));
  if (normalized.some((item) => !item.name || item.productionCost == null || item.retailPrice == null || item.retailPrice <= 0 || item.wholesalePrice == null)) return res.status(400).json({ error: "Invalid presentation data." });
  const product = await sequelize.transaction(async (transaction) => {
    const created = await DispatchProduct.create({ name, indirectPercentage, active: req.body.active !== false, createdBy: req.user.id, updatedBy: req.user.id }, { transaction });
    if (normalized.length) await DispatchPresentation.bulkCreate(normalized.map((item) => ({ ...item, productId: created.id, productionCost: centsToMoney(item.productionCost), retailPrice: centsToMoney(item.retailPrice), wholesalePrice: centsToMoney(item.wholesalePrice) })), { transaction });
    return DispatchProduct.findByPk(created.id, { include: [productInclude], transaction });
  });
  res.status(201).json(productJson(product));
}));

router.put("/dispatch-products/:id", asyncRoute(async (req, res) => {
  const product = await DispatchProduct.findByPk(req.params.id);
  if (!product) return res.status(404).json({ error: "Product not found." });
  const name = cleanText(req.body.name, 160);
  const indirectPercentage = Number(req.body.indirectPercentage);
  if (!name || !Number.isFinite(indirectPercentage) || indirectPercentage < 0 || indirectPercentage > 1000) return res.status(400).json({ error: "Invalid product data." });
  await product.update({ name, indirectPercentage, active: req.body.active !== false, updatedBy: req.user.id });
  res.json(productJson(product));
}));

router.delete("/dispatch-products/:id", asyncRoute(async (req, res) => {
  const product = await DispatchProduct.findByPk(req.params.id);
  if (!product) return res.status(404).json({ error: "Product not found." });
  await sequelize.transaction(async (transaction) => {
    await product.update({ active: false, updatedBy: req.user.id }, { transaction });
    await DispatchPresentation.update({ active: false }, { where: { productId: product.id }, transaction });
  });
  res.status(204).end();
}));

router.post("/dispatch-products/:id/presentations", asyncRoute(async (req, res) => {
  const product = await DispatchProduct.findByPk(req.params.id);
  const name = cleanText(req.body.name, 120);
  const productionCost = moneyToCents(req.body.productionCost);
  const retailPrice = moneyToCents(req.body.retailPrice);
  const wholesalePrice = moneyToCents(req.body.wholesalePrice ?? 0);
  if (!product) return res.status(404).json({ error: "Product not found." });
  if (!name || productionCost == null || retailPrice == null || wholesalePrice == null || retailPrice <= 0) return res.status(400).json({ error: "Invalid presentation data." });
  const presentation = await DispatchPresentation.create({ productId: product.id, name, productionCost: centsToMoney(productionCost), retailPrice: centsToMoney(retailPrice), wholesalePrice: centsToMoney(wholesalePrice) });
  res.status(201).json(presentation);
}));

router.put("/dispatch-presentations/:id", asyncRoute(async (req, res) => {
  const presentation = await DispatchPresentation.findByPk(req.params.id);
  const name = cleanText(req.body.name, 120);
  const productionCost = moneyToCents(req.body.productionCost);
  const retailPrice = moneyToCents(req.body.retailPrice);
  const wholesalePrice = moneyToCents(req.body.wholesalePrice ?? 0);
  if (!presentation) return res.status(404).json({ error: "Presentation not found." });
  if (!name || productionCost == null || retailPrice == null || wholesalePrice == null || retailPrice <= 0) return res.status(400).json({ error: "Invalid presentation data." });
  await presentation.update({ name, productionCost: centsToMoney(productionCost), retailPrice: centsToMoney(retailPrice), wholesalePrice: centsToMoney(wholesalePrice), active: req.body.active !== false });
  res.json(presentation);
}));

router.delete("/dispatch-presentations/:id", asyncRoute(async (req, res) => {
  const presentation = await DispatchPresentation.findByPk(req.params.id);
  if (!presentation) return res.status(404).json({ error: "Presentation not found." });
  await presentation.update({ active: false });
  res.status(204).end();
}));

router.post("/dispatches", asyncRoute(async (req, res) => {
  const validationError = validateDispatchInput(req.body);
  if (validationError) return res.status(400).json({ error: validationError });
  const existing = await Dispatch.findOne({ where: { idempotencyKey: req.body.idempotencyKey }, include: [{ model: DispatchItem, as: "items" }] });
  if (existing) return res.json(existing);
  const grouped = new Map();
  for (const item of req.body.items) grouped.set(item.presentationId, (grouped.get(item.presentationId) || 0) + Number(item.quantity));
  const created = await sequelize.transaction(async (transaction) => {
    const presentations = await DispatchPresentation.findAll({ where: { id: [...grouped.keys()], active: true }, include: [{ model: DispatchProduct, as: "product", where: { active: true } }], transaction, lock: transaction.LOCK.UPDATE });
    if (presentations.length !== grouped.size) throw Object.assign(new Error("One or more presentations are unavailable."), { status: 409 });
    let amountCents = 0; let costCents = 0;
    const items = presentations.map((presentation) => {
      const quantity = grouped.get(presentation.id);
      const selected = req.body.saleType === "wholesale" && moneyToCents(presentation.wholesalePrice) > 0 ? presentation.wholesalePrice : presentation.retailPrice;
      const unitPrice = moneyToCents(selected);
      const unitCost = totalUnitCostCents(presentation.productionCost, presentation.product.indirectPercentage);
      amountCents += unitPrice * quantity; costCents += unitCost * quantity;
      return { productId: presentation.productId, presentationId: presentation.id, productNameSnapshot: presentation.product.name, presentationNameSnapshot: presentation.name, quantity, unitPrice: centsToMoney(unitPrice), unitCost: centsToMoney(unitCost), subtotal: centsToMoney(unitPrice * quantity), totalCost: centsToMoney(unitCost * quantity) };
    });
    const dispatch = await Dispatch.create({ dispatchNumber: `DL-${Date.now()}-${Math.floor(Math.random() * 10000).toString().padStart(4, "0")}`, idempotencyKey: req.body.idempotencyKey, customerName: cleanText(req.body.customerName, 160), saleType: req.body.saleType, totalAmount: centsToMoney(amountCents), totalCost: centsToMoney(costCents), createdBy: req.user.id }, { transaction });
    await DispatchItem.bulkCreate(items.map((item) => ({ ...item, dispatchId: dispatch.id })), { transaction });
    return Dispatch.findByPk(dispatch.id, { include: [{ model: DispatchItem, as: "items" }], transaction });
  });
  res.status(201).json(created);
}));

router.get("/dispatches", asyncRoute(async (req, res) => {
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
  const where = {};
  if (req.query.status && ["confirmed", "cancelled"].includes(req.query.status)) where.status = req.query.status;
  if (req.query.from || req.query.to) where.createdAt = { ...(req.query.from ? { [Op.gte]: new Date(`${req.query.from}T00:00:00.000Z`) } : {}), ...(req.query.to ? { [Op.lt]: new Date(`${req.query.to}T00:00:00.000Z`) } : {}) };
  if (req.query.search) where[Op.or] = [{ dispatchNumber: { [Op.iLike]: `%${cleanText(req.query.search, 80)}%` } }, { customerName: { [Op.iLike]: `%${cleanText(req.query.search, 80)}%` } }];
  const result = await Dispatch.findAndCountAll({ where, include: [{ model: DispatchItem, as: "items" }, { model: User, as: "creator", attributes: ["id", "name", "username"] }], order: [["createdAt", "DESC"]], distinct: true, limit, offset: (page - 1) * limit });
  res.json({ rows: result.rows, pagination: { page, limit, total: result.count, pages: Math.ceil(result.count / limit) } });
}));

router.get("/dispatches/:id", asyncRoute(async (req, res) => {
  const dispatch = await Dispatch.findByPk(req.params.id, { include: [{ model: DispatchItem, as: "items" }, { model: User, as: "creator", attributes: ["id", "name", "username"] }] });
  if (!dispatch) return res.status(404).json({ error: "Dispatch not found." });
  res.json(dispatch);
}));

router.post("/dispatches/:id/cancel", asyncRoute(async (req, res) => {
  const reason = cleanText(req.body.reason, 500);
  if (reason.length < 5) return res.status(400).json({ error: "A cancellation reason is required." });
  const dispatch = await Dispatch.findByPk(req.params.id);
  if (!dispatch) return res.status(404).json({ error: "Dispatch not found." });
  if (dispatch.status === "cancelled") return res.status(409).json({ error: "Dispatch is already cancelled." });
  await dispatch.update({ status: "cancelled", cancelledBy: req.user.id, cancelledAt: new Date(), cancellationReason: reason });
  res.json(dispatch);
}));

router.get("/dispatch-analytics/summary", asyncRoute(async (req, res) => {
  const range = periodRange(String(req.query.period || "month"), String(req.query.reference || ""));
  if (!range) return res.status(400).json({ error: "Invalid period or reference date." });
  const rows = await Dispatch.findAll({ where: { status: "confirmed", createdAt: { [Op.gte]: range.start, [Op.lt]: range.end } }, include: [{ model: DispatchItem, as: "items" }], order: [["createdAt", "ASC"]] });
  let sales = 0; let costs = 0; let units = 0; const products = new Map(); const buckets = new Map();
  for (const row of rows) {
    const amount = moneyToCents(row.totalAmount); const cost = moneyToCents(row.totalCost); sales += amount; costs += cost;
    const day = row.createdAt.toISOString().slice(0, 10); buckets.set(day, (buckets.get(day) || 0) + amount);
    for (const item of row.items) { units += item.quantity; const key = `${item.productNameSnapshot}|${item.presentationNameSnapshot}`; const current = products.get(key) || { productName: item.productNameSnapshot, presentationName: item.presentationNameSnapshot, quantity: 0, salesCents: 0, costCents: 0 }; current.quantity += item.quantity; current.salesCents += moneyToCents(item.subtotal); current.costCents += moneyToCents(item.totalCost); products.set(key, current); }
  }
  const profit = sales - costs;
  res.json({ summary: { sales: centsToMoney(sales), costs: centsToMoney(costs), profit: centsToMoney(profit), margin: sales ? Number((profit * 100 / sales).toFixed(2)) : 0, units, orders: rows.length, averageTicket: centsToMoney(rows.length ? Math.round(sales / rows.length) : 0) }, sales: [...buckets].map(([date, value]) => ({ date, value: centsToMoney(value) })), products: [...products.values()].sort((a, b) => b.salesCents - a.salesCents).map((item) => ({ ...item, sales: centsToMoney(item.salesCents), costs: centsToMoney(item.costCents), profit: centsToMoney(item.salesCents - item.costCents), margin: item.salesCents ? Number(((item.salesCents - item.costCents) * 100 / item.salesCents).toFixed(2)) : 0, share: sales ? Number((item.salesCents * 100 / sales).toFixed(2)) : 0, salesCents: undefined, costCents: undefined })) });
}));

router.get("/dispatch-analytics/reconciliation", asyncRoute(async (req, res) => {
  const range = periodRange(String(req.query.period || "month"), String(req.query.reference || ""));
  if (!range) return res.status(400).json({ error: "El periodo o la fecha de referencia no son válidos." });
  const from = range.start.toISOString().slice(0, 10);
  const to = range.end.toISOString().slice(0, 10);
  const canReadProduction = req.moduleIds.has("traz");
  const [formats, productionRecords, dispatches] = await Promise.all([
    canReadProduction ? Format.findAll({ where: { moduleId: "traz" }, attributes: ["id", "name", "fields"] }) : [],
    canReadProduction ? Record.findAll({ where: { moduleId: "traz", date: { [Op.gte]: from, [Op.lt]: to } }, order: [["date", "ASC"]] }) : [],
    Dispatch.findAll({ where: { status: "confirmed", createdAt: { [Op.gte]: range.start, [Op.lt]: range.end } }, include: [{ model: DispatchItem, as: "items" }], order: [["createdAt", "ASC"]] }),
  ]);
  const productionFormats = new Map(formats.filter((format) => format.id === "f_prod" || /producci[oó]n/i.test(format.name)).map((format) => [format.id, format]));
  const products = new Map();
  let productionTotal = 0; let dispatchedTotal = 0; let salesCents = 0;
  const getProduct = (name) => { const key = String(name || "Sin producto").trim().toLocaleLowerCase("es"); if (!products.has(key)) products.set(key, { product: String(name || "Sin producto").trim(), producedKg: 0, dispatchedUnits: 0, salesCents: 0 }); return products.get(key); };
  for (const record of productionRecords) {
    const format = productionFormats.get(record.fmt); if (!format) continue;
    const productField = format.fields.find((field) => field.t === "producto" || /^producto$/i.test(field.n));
    const quantityField = format.fields.find((field) => /cantidad producida/i.test(field.n));
    const quantity = Number(quantityField ? record.vals?.[quantityField.n] : NaN);
    if (!Number.isFinite(quantity)) continue;
    productionTotal += quantity; getProduct(productField ? record.vals?.[productField.n] : "Sin producto").producedKg += quantity;
  }
  for (const dispatch of dispatches) for (const item of dispatch.items) {
    dispatchedTotal += item.quantity; salesCents += moneyToCents(item.subtotal) || 0;
    const row = getProduct(item.productNameSnapshot); row.dispatchedUnits += item.quantity; row.salesCents += moneyToCents(item.subtotal) || 0;
  }
  res.json({ period: { from, toExclusive: to }, dispatchWindow: { firstAt: dispatches[0]?.createdAt || null, lastAt: dispatches.at(-1)?.createdAt || null }, summary: { producedKg: canReadProduction ? productionTotal : null, dispatchedUnits: dispatchedTotal, sales: centsToMoney(salesCents), productionRecords: canReadProduction ? productionRecords.filter((record) => productionFormats.has(record.fmt)).length : null, dispatches: dispatches.length }, products: [...products.values()].sort((a, b) => a.product.localeCompare(b.product, "es")).map((row) => ({ ...row, producedKg: canReadProduction ? row.producedKg : null, sales: centsToMoney(row.salesCents), salesCents: undefined })), warning: canReadProduction ? "No se calcula diferencia contra inventario físico: faltan un conteo físico persistente por producto/presentación y factores confiables de conversión entre kg y cada unidad o presentación despachada." : "Los datos de producción requieren acceso a Trazabilidad." });
}));

export default router;
