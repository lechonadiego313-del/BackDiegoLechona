import test from "node:test";
import assert from "node:assert/strict";
import { evaluateBulkRecord, evaluateRecord, parsePagination, recordDateMatchesMonth, traceRecordsSql, validMonth, validateBulkValues, validateFormat, validateRecordTimes, validateRecordValues } from "../src/domain.js";
import { inferredFormatConfig } from "../src/modules.js";

test("validMonth accepts only valid YYYY-MM values", () => {
  assert.equal(validMonth("2026-10"), true);
  assert.equal(validMonth("2026-13"), false);
  assert.equal(validMonth("2026-2"), false);
});

test("record dates must be real dates inside the selected month", () => {
  assert.equal(recordDateMatchesMonth("2026-10-31", "2026-10"), true);
  assert.equal(recordDateMatchesMonth("2026-11-01", "2026-10"), false);
  assert.equal(recordDateMatchesMonth("2026-02-30", "2026-02"), false);
});

test("evaluateRecord marks out-of-range numbers and negative checks", () => {
  const format = {
    fields: [
      { n: "Temperatura", t: "num", u: "°C", min: 0, max: 4 },
      { n: "Empaque íntegro", t: "chk" },
    ],
  };
  assert.deepEqual(evaluateRecord(format, { Temperatura: "5", "Empaque íntegro": "No" }), [
    "Temperatura: 5 °C fuera de rango [0 a 4]",
    "Empaque íntegro: No conforme",
  ]);
  assert.deepEqual(evaluateRecord(format, { Temperatura: "4", "Empaque íntegro": "Sí" }), []);
});

test("evidence of pests is a deviation only when evidence exists", () => {
  const format = {
    fields: [{ n: "Evidencia de plagas", t: "chk" }],
  };
  assert.deepEqual(evaluateRecord(format, { "Evidencia de plagas": "No" }), []);
  assert.deepEqual(evaluateRecord(format, { "Evidencia de plagas": "Sí" }), [
    "Evidencia de plagas: No conforme",
  ]);
});

test("evaluateRecord supports equipment ranges and Cumple / No cumple fields", () => {
  const format = { fields: [
    { n: "Temperatura", t: "num", u: "°C", min: 0, max: 4 },
    { n: "Condición", t: "cumple" },
  ] };
  assert.deepEqual(evaluateRecord(format, { Temperatura: "-10", Condición: "No cumple" }, {
    Temperatura: { min: -20, max: -15, label: "Cava 1 (Congelación)" },
  }), [
    "Temperatura: -10 °C fuera de rango para Cava 1 (Congelación) [-20 a -15]",
    "Condición: No cumple",
  ]);
});

test("validateFormat rejects reversed numeric limits", () => {
  assert.match(validateFormat({
    name: "Temperatura",
    freq: "Diario",
    fields: [{ n: "Lectura", t: "num", min: 5, max: 2 }],
  }), /límites numéricos/);
  assert.equal(validateFormat({
    name: "Temperatura",
    freq: "Diario",
    fields: [{ n: "Lectura", t: "num", min: 2, max: 5 }],
  }), "");
});

test("validateFormat accepts every fixed master field exposed by the frontend", () => {
  assert.equal(validateFormat({
    name: "POES",
    freq: "Diario",
    fields: [
      { n: "Responsable", t: "responsable" },
      { n: "Superficie", t: "superficie" },
      { n: "Utensilio", t: "utensilio" },
      { n: "Tipo de plaga", t: "tipo_plaga" },
    ],
  }), "");
});

test("format attachment option accepts only boolean values", () => {
  const base = { name: "Control con soporte", freq: "Por evento", fields: [{ n: "Detalle", t: "txt" }] };
  assert.equal(validateFormat({ ...base, config: { bulkMode: "none", allowAttachment: true } }), "");
  assert.equal(validateFormat({ ...base, config: { bulkMode: "none", allowAttachment: false } }), "");
  assert.match(validateFormat({ ...base, config: { bulkMode: "none", allowAttachment: "yes" } }), /adjunto/);
});

test("time is a valid independent field type with canonical record values", () => {
  const format = { fields: [{ n: "Hora de revisión", t: "time" }] };
  assert.equal(validateFormat({ name: "Revisión", freq: "Diario", fields: format.fields }), "");
  assert.equal(validateRecordValues(format, { "Hora de revisión": "08:35" }), "");
  assert.equal(validateRecordValues(format, { "Hora de revisión": "" }), "");
  assert.match(validateRecordValues(format, { "Hora de revisión": "8:35" }), /HH:mm/);
  assert.match(validateRecordValues(format, { "Hora de revisión": "24:00" }), /HH:mm/);
});

test("record value validation preserves numeric validation", () => {
  const format = { fields: [{ n: "Temperatura", t: "num" }] };
  assert.equal(validateRecordValues(format, { Temperatura: "4.5" }), "");
  assert.match(validateRecordValues(format, { Temperatura: "cuatro" }), /número válido/);
});

test("bulk personnel records validate independent dynamic criteria", () => {
  const format = { config: { bulkMode: "personnel" }, fields: [
    { n: "Uñas limpias", t: "cumple" },
    { n: "Uniforme", t: "cumple" },
  ] };
  const values = { __bulk: { mode: "personnel", items: [
    { masterId: "person-1", masterName: "Ana", results: { "Uñas limpias": "Cumple", Uniforme: "No cumple" } },
    { masterId: "person-2", masterName: "Luis", results: { "Uñas limpias": "No cumple", Uniforme: "Cumple" } },
  ] } };
  assert.equal(validateBulkValues(format, values), "");
  assert.deepEqual(evaluateBulkRecord(format, values), ["Ana · Uniforme: No cumple", "Luis · Uñas limpias: No cumple"]);
  assert.match(validateBulkValues(format, { __bulk: { mode: "personnel", items: [
    { masterId: "person-1", results: { "Uñas limpias": "Cumple" } },
  ] } }), /Completa/);
});

test("bulk surface records validate one result per surface", () => {
  const format = { config: { bulkMode: "surfaces", defaultResult: "Cumple" }, fields: [] };
  const values = { __bulk: { mode: "surfaces", items: [
    { masterId: "surface-1", masterName: "Mesón", result: "Cumple" },
    { masterId: "surface-2", masterName: "Piso", result: "No cumple" },
  ] } };
  assert.equal(validateBulkValues(format, values), "");
  assert.deepEqual(evaluateBulkRecord(format, values), ["Piso: No cumple"]);
});

test("BPM and POS or OS formats infer bulk modes while concentration stays normal", () => {
  assert.equal(inferredFormatConfig("bpm", "Revisión diaria").bulkMode, "personnel");
  assert.deepEqual(inferredFormatConfig("lyd", "P.O.S. apertura"), { bulkMode: "surfaces", defaultResult: "Cumple" });
  assert.equal(inferredFormatConfig("lyd", "OS cierre").bulkMode, "surfaces");
  assert.equal(inferredFormatConfig("lyd", "Concentración desinfectante").bulkMode, "none");
});

test("validateFormat allows a time only on Cumple / No cumple fields", () => {
  assert.equal(validateFormat({
    name: "Inspección",
    freq: "Diario",
    fields: [{ n: "Higiene de manos", t: "cumple", includeTime: true }],
  }), "");
  assert.match(validateFormat({
    name: "Inspección",
    freq: "Diario",
    fields: [{ n: "Hora de inspección", t: "date", includeTime: true }],
  }), /Solo los campos/);
  assert.match(validateFormat({
    name: "Inspección",
    freq: "Diario",
    fields: [
      { n: "Higiene de manos", t: "cumple", includeTime: true },
      { n: "Higiene de manos", t: "cumple", includeTime: true },
    ],
  }), /nombres únicos/);
});

test("validateRecordTimes accepts only valid times for configured compliance fields", () => {
  const format = { fields: [
    { n: "Higiene de manos", t: "cumple", includeTime: true },
    { n: "Uniforme", t: "cumple" },
  ] };
  assert.equal(validateRecordTimes(format, { "Higiene de manos": "08:35" }), "");
  assert.equal(validateRecordTimes(format, {}), "");
  assert.equal(validateRecordTimes(format, undefined), "Las horas del registro deben enviarse como un objeto.");
  assert.match(validateRecordTimes(format, { "Higiene de manos": "25:00" }), /HH:mm/);
  assert.match(validateRecordTimes(format, { Uniforme: "08:35" }), /no tiene una hora configurada/);
});

test("required inspection times must be enabled and present", () => {
  assert.match(validateFormat({
    name: "Inspección",
    freq: "Diario",
    fields: [{ n: "Higiene", t: "cumple", includeTime: false, timeRequired: true }],
  }), /debe estar habilitada/);
  const format = { fields: [
    { n: "Higiene", t: "cumple", includeTime: true, timeRequired: true },
    { n: "Uniforme", t: "cumple", includeTime: true, timeRequired: false },
  ] };
  assert.match(validateRecordTimes(format, { Higiene: "", Uniforme: "" }), /obligatoria/);
  assert.equal(validateRecordTimes(format, { Higiene: "07:15", Uniforme: "" }), "");
});

test("parsePagination enforces bounded one-based pagination", () => {
  assert.deepEqual(parsePagination({ page: "3", limit: "10" }), {
    error: "",
    pagination: { page: 3, pageSize: 10, offset: 20 },
  });
  assert.deepEqual(parsePagination({}), { error: "", pagination: null });
  assert.match(parsePagination({ page: "0" }).error, /página/);
  assert.match(parsePagination({ limit: "101" }).error, /límite/);
});

test("trace query performs exact case-insensitive JSON value matching in PostgreSQL", () => {
  const sql = traceRecordsSql();
  assert.match(sql, /jsonb_each_text/);
  assert.match(sql, /lower\(field\.value\) = lower\(\$lot\)/);
  assert.match(sql, /WHERE EXISTS/);
  assert.match(sql, /r\."moduleId" = ANY\(\$moduleIds::text\[\]\)/);
  assert.match(sql, /\$lot/);
  assert.doesNotMatch(sql, /ILIKE|%/);
});
