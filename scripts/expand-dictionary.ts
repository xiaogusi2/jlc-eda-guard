/**
 * 扩充基础库字典：用官方 LIB_Device.search 发现基础库候选，
 * 再用 LIB_Device.getByLcscIds 逐颗核验后合并进 data/jlc-basic-parts.json。
 *
 * 用法：
 *   npx tsx scripts/expand-dictionary.ts            # 只生成 data/tmp/dictionary-expansion-report.json
 *   npx tsx scripts/expand-dictionary.ts --write    # 核验通过后写入 data/jlc-basic-parts.json
 *
 * 说明：LIB_Device.search 支持 `basic` 关键词过滤（官方文档 remarks 说明），
 * 但需要等待系统库列表初始化（冷启动约 2 秒）；batchSearchDevices 在当前
 * lceda-pro 4.1.128 客户端报 “result.lists is not an array”，故不使用。
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { LcedaClient } from "../src/eda-bridge/client.js";
import {
  normalizePackage,
  parseCapacitance,
  isBasicClass,
  type BasicPart,
  type BasicPartDictionary,
} from "../src/bom/dictionary.js";
import { parseResistance } from "../src/rules/util.js";

interface OfficialLite {
  name: string;
  description: string;
  op: Record<string, string>;
  __error?: string;
}

interface Candidate {
  part: BasicPart;
  sourceQuery: string;
}

const dictPath = resolve("data/jlc-basic-parts.json");
const reportPath = resolve("data/tmp/dictionary-expansion-report.json");
const dict = JSON.parse(readFileSync(dictPath, "utf8")) as BasicPartDictionary;
const write = process.argv.includes("--write");
const existingCodes = new Set(dict.parts.map((p) => p.lcsc.toUpperCase()));

const PACKAGES = ["0402", "0603", "0805", "1206"] as const;
const R_VALUES = [
  "0", "1", "1.5", "2.2", "3.3", "4.7", "10", "22", "33", "47", "68", "100", "150", "220",
  "330", "470", "680", "820", "1k", "1.2k", "1.5k", "2k", "2.2k", "2.7k", "3.3k", "4.7k",
  "5.1k", "6.8k", "10k", "12k", "15k", "20k", "22k", "33k", "47k", "68k", "100k", "150k",
  "220k", "330k", "470k", "1M",
];
const C_VALUES = [
  "1pF", "2pF", "3pF", "4.7pF", "5pF", "10pF", "12pF", "15pF", "18pF", "20pF", "22pF", "27pF",
  "33pF", "47pF", "68pF", "100pF", "150pF", "220pF", "470pF", "1nF", "2.2nF", "4.7nF", "10nF",
  "22nF", "47nF", "68nF", "100nF", "220nF", "470nF", "1uF", "2.2uF", "4.7uF", "10uF", "22uF",
  "47uF", "100uF",
];

const SPECIAL_QUERIES: { wd: string; max: number }[] = [
  { wd: "basic 稳压", max: 40 },
  { wd: "basic MOS", max: 30 },
  { wd: "basic 场效应管", max: 20 },
  { wd: "basic ESD", max: 25 },
  { wd: "basic TVS", max: 25 },
  { wd: "basic 二极管", max: 25 },
  { wd: "basic 晶振", max: 25 },
  { wd: "basic 磁珠", max: 10 },
  { wd: "basic 功率电感", max: 15 },
  { wd: "basic LED", max: 20 },
];

function parseVoltage(text: string): number | null {
  const match = /([0-9]*\.?[0-9]+)\s*V/.exec(text);
  return match ? Number(match[1]) : null;
}
function parsePowerW(text: string): number | null {
  const mw = /([0-9]*\.?[0-9]+)\s*mW/i.exec(text);
  if (mw) return Number(mw[1]) / 1000;
  const w = /([0-9]*\.?[0-9]+)\s*W/i.exec(text);
  return w ? Number(w[1]) : null;
}
function normTol(text: string): string {
  return String(text ?? "").replace(/±/g, "").replace(/\s+/g, "").toUpperCase();
}
function cleanModel(name: string): string {
  return name.replace(/_C\d+$/i, "").replace(/\s*\(.*$/, "").replace(/\s+RANGE.*$/i, "").trim();
}

const client = new LcedaClient({ workDir: resolve("data/tmp") });
const project = resolve("_test/demo/示例工程_快速入门.eprj3");

function pickLiteExpr(): string {
  return `(d) => ({
    name: d.name || "",
    description: d.description || "",
    op: {
      "Supplier Part": d.otherProperty?.["Supplier Part"] || "",
      "Supplier Footprint": d.otherProperty?.["Supplier Footprint"] || "",
      "JLCPCB Part Class": d.otherProperty?.["JLCPCB Part Class"] || "",
      "Value": d.otherProperty?.["Value"] || "",
      "Tolerance": d.otherProperty?.["Tolerance"] || "",
      "Power(Watts)": d.otherProperty?.["Power(Watts)"] || "",
      "Voltage Rating": d.otherProperty?.["Voltage Rating"] || "",
      "Temperature Coefficient": d.otherProperty?.["Temperature Coefficient"] || "",
      "Manufacturer Part": d.otherProperty?.["Manufacturer Part"] || "",
      "LCSC Part Name": d.otherProperty?.["LCSC Part Name"] || "",
      "Manufacturer": d.otherProperty?.["Manufacturer"] || "",
      "Type": d.otherProperty?.["Type"] || "",
    },
  })`;
}

async function searchBatch(
  session: Parameters<LcedaClient["invoke"]>[0],
  queries: string[],
  pageSize: number,
): Promise<Record<string, OfficialLite[]>> {
  const code = `
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 30; i++) {
  try { await eda.lib_Device.search("basic 10k 0402", undefined, undefined, undefined, 3, 1); break; }
  catch (e) { await sleep(500); }
}
const pick = ${pickLiteExpr()};
const out = {};
const qs = ${JSON.stringify(queries)};
for (const wd of qs) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const items = await eda.lib_Device.search(wd, undefined, undefined, undefined, ${pageSize}, 1);
      out[wd] = (items || []).map(pick);
      break;
    } catch (e) {
      if (attempt === 3) out[wd] = [{ __error: String(e && e.message || e) }];
      else await sleep(800);
    }
  }
}
return out;
`;
  return await client.invoke<Record<string, OfficialLite[]>>(session, code, {
    tag: "expand-search",
    timeoutMs: 240_000,
  });
}

const searchResults = new Map<string, OfficialLite[]>();
const rQueries: { q: string; pkg: string; value: string }[] = [];
const cQueries: { q: string; pkg: string; value: string }[] = [];
for (const pkg of PACKAGES) {
  for (const value of R_VALUES) rQueries.push({ q: `basic ${pkg} ${value}`, pkg, value });
  for (const value of C_VALUES) cQueries.push({ q: `basic ${pkg} ${value}`, pkg, value });
}
const allQueries = [...rQueries.map((r) => r.q), ...cQueries.map((c) => c.q)];
const specialQueries = SPECIAL_QUERIES.map((s) => s.wd);

const startedAt = Date.now();
await client.withSession(
  project,
  async (session) => {
    const chunks: string[][] = [];
    for (let i = 0; i < allQueries.length; i += 32) chunks.push(allQueries.slice(i, i + 32));
    for (let i = 0; i < specialQueries.length; i += 8) chunks.push(specialQueries.slice(i, i + 8));
    let index = 0;
    for (const chunk of chunks) {
      index++;
      const pageSize = chunk.some((q) => SPECIAL_QUERIES.some((s) => s.wd === q)) ? 100 : 3;
      const res = await searchBatch(session, chunk, pageSize);
      for (const [wd, items] of Object.entries(res)) searchResults.set(wd, items);
      if (index % 4 === 0) console.log(`搜索进度 ${index}/${chunks.length}（${((Date.now() - startedAt) / 1000).toFixed(1)}s）`);
    }
  },
  { timeoutMs: 900_000 },
);
console.log(`搜索完成：${searchResults.size} 个搜索词，${((Date.now() - startedAt) / 1000).toFixed(1)}s`);

const candidates: Candidate[] = [];

function resistanceScore(item: OfficialLite): number {
  const tol = normTol(item.op["Tolerance"] ?? "");
  const tolScore = tol === "1%" ? 3 : tol === "5%" ? 1 : 0;
  return tolScore * 1000 + (parsePowerW(item.op["Power(Watts)"] ?? "") ?? 0) * 10000;
}
function capacitanceScore(item: OfficialLite): number {
  const die = (item.op["Temperature Coefficient"] ?? "").toUpperCase();
  const dieScore = die.includes("X7R") ? 4 : die.includes("X5R") ? 3 : die.includes("X7S") ? 2 : die.includes("C0G") || die.includes("NP0") ? 2 : 1;
  const v = parseVoltage(item.op["Voltage Rating"] ?? "") ?? parseVoltage(item.description) ?? 0;
  return dieScore * 1000 + v * 10;
}
function priceFor(kind: BasicPart["kind"], pkg: string, value: string): number {
  const table: Record<string, number> = { "0201": 0.002, "0402": 0.0024, "0603": 0.004, "0805": 0.008, "1206": 0.015 };
  const base = table[pkg] ?? 0.01;
  if (kind === "resistor") return base;
  if (kind === "capacitor") return Math.round(base * 2 * 10000) / 10000;
  if (kind === "ic") return 0.25;
  if (kind === "diode") return /KT-/.test(value) ? 0.015 : 0.03;
  if (kind === "inductor") return 0.05;
  return 0.08;
}

// 1) 电阻 / 电容
for (const spec of rQueries) {
  const items = (searchResults.get(spec.q) ?? []).filter((it) => it.__error === undefined && isBasicClass(it.op["JLCPCB Part Class"] ?? ""));
  const expectedOhm = parseResistance(spec.value);
  if (expectedOhm === null) continue;
  const hits = items.filter((it) => normalizePackage(it.op["Supplier Footprint"] ?? "") === spec.pkg && /电阻/.test(it.description) && parseResistance(it.op["Value"] ?? "") === expectedOhm);
  if (hits.length === 0) continue;
  hits.sort((a, b) => resistanceScore(b) - resistanceScore(a));
  const it = hits[0]!;
  const lcsc = it.op["Supplier Part"]!;
  if (existingCodes.has(lcsc.toUpperCase()) || candidates.some((c) => c.part.lcsc === lcsc)) continue;
  const powerW = parsePowerW(it.op["Power(Watts)"] ?? "") ?? undefined;
  const tol = normTol(it.op["Tolerance"] ?? "");
  const part: BasicPart = {
    lcsc,
    kind: "resistor",
    package: spec.pkg,
    value: spec.value,
    spec: { ohm: expectedOhm, ...(tol ? { tolerance: tol } : {}), ...(powerW !== undefined ? { powerW } : {}) },
    basic: true,
    verified: true,
    price: priceFor("resistor", spec.pkg, spec.value),
    description: `${spec.pkg} ${it.op["Value"] ?? spec.value} ${tol || ""} ${it.op["LCSC Part Name"] ?? it.name}`.replace(/\s+/g, " ").trim(),
  };
  candidates.push({ part, sourceQuery: spec.q });
}

for (const spec of cQueries) {
  const items = (searchResults.get(spec.q) ?? []).filter((it) => it.__error === undefined && isBasicClass(it.op["JLCPCB Part Class"] ?? ""));
  const expectedF = parseCapacitance(spec.value);
  if (expectedF === null) continue;
  const hits = items.filter((it) => {
    if (normalizePackage(it.op["Supplier Footprint"] ?? "") !== spec.pkg) return false;
    if (!(/电容/.test(it.description) || /容值:/.test(it.description) || it.op["Temperature Coefficient"])) return false;
    const f = parseCapacitance(it.op["Value"] ?? "") ?? parseCapacitance(/容值:([^;]+)/.exec(it.description)?.[1] ?? "");
    return f !== null && Math.abs(f - expectedF) <= expectedF * 0.05;
  });
  if (hits.length === 0) continue;
  hits.sort((a, b) => capacitanceScore(b) - capacitanceScore(a));
  const it = hits[0]!;
  const lcsc = it.op["Supplier Part"]!;
  if (existingCodes.has(lcsc.toUpperCase()) || candidates.some((c) => c.part.lcsc === lcsc)) continue;
  const voltageV = parseVoltage(/额定电压:([^;]+)/.exec(it.description)?.[1] ?? "") ?? parseVoltage(it.op["Voltage Rating"] ?? "") ?? parseVoltage(it.description) ?? undefined;
  const dielectric = (it.op["Temperature Coefficient"] ?? "").trim() || (/温度系数:([^;]+)/.exec(it.description)?.[1] ?? "").trim() || undefined;
  const tolRaw = it.op["Tolerance"] ?? "";
  const tol = normTol(tolRaw);
  const part: BasicPart = {
    lcsc,
    kind: "capacitor",
    package: spec.pkg,
    value: spec.value,
    spec: {
      capacitanceF: expectedF,
      ...(voltageV !== undefined ? { voltageV } : {}),
      ...(dielectric ? { dielectric } : {}),
      ...(tol ? { tolerance: tol } : {}),
    },
    basic: true,
    verified: true,
    price: priceFor("capacitor", spec.pkg, spec.value),
    description: `${spec.pkg} ${spec.value} ${voltageV !== undefined ? `${voltageV}V ` : ""}${dielectric ?? ""} ${tol || ""} ${it.op["LCSC Part Name"] ?? ""}`.replace(/\s+/g, " ").trim(),
  };
  candidates.push({ part, sourceQuery: spec.q });
}
console.log(`电阻/电容匹配：${candidates.length} 条`);

// 2) 特殊器件
const specialStart = candidates.length;
const addedSpecialByCat = new Map<string, number>();
for (const special of SPECIAL_QUERIES) {
  const max = special.max;
  const added = addedSpecialByCat.get(special.wd) ?? 0;
  let count = added;
  const items = (searchResults.get(special.wd) ?? []).filter((it) => it.__error === undefined && isBasicClass(it.op["JLCPCB Part Class"] ?? ""));
  for (const it of items) {
    if (count >= max) break;
    const lcsc = it.op["Supplier Part"]!;
    if (!lcsc || existingCodes.has(lcsc.toUpperCase()) || candidates.some((c) => c.part.lcsc === lcsc)) continue;
    const pkg = normalizePackage(it.op["Supplier Footprint"] ?? "");
    if (!pkg || /\s/.test(pkg)) continue;
    const desc = it.description;
    const opType = it.op["Type"] ?? "";
    const name = it.name;
    const mfr = it.op["Manufacturer Part"] ?? "";
    const model = cleanModel(mfr || name);
    let part: BasicPart | null = null;

    if (/晶振/.test(desc) || /晶振/.test(opType)) {
      const freq = it.op["Value"] || /频率:([^;]+)/.exec(desc)?.[1] || "";
      if (!freq) continue;
      const aliases = new Set<string>([freq, name, mfr]);
      const m = /^([0-9.]+)\s*(MHz|kHz|KHz|MHZ|KHZ)$/i.exec(freq.trim());
      if (m) {
        const num = m[1]!;
        const unit = m[2]!.toLowerCase();
        if (unit === "mhz") { aliases.add(`${num}M`); aliases.add(`${num}.000MHz`); }
        else { aliases.add(`${num}kHz`); aliases.add(`${num}K`); }
      }
      part = { lcsc, kind: "other", package: pkg, value: freq.trim(), aliases: [...aliases].filter(Boolean), spec: { function: "crystal" }, basic: true, verified: true, price: 0.35, description: `${pkg} ${freq.trim()} ${desc}`.slice(0, 160) };
    } else if (/磁珠/.test(desc) || /磁珠/.test(opType) || /阻抗@频率:/.test(desc)) {
      const imp = /阻抗@频率:([^;]+)/.exec(desc)?.[1]?.trim() ?? "";
      const baseImp = imp.replace(/@.*/, "").replace(/Ω/gi, "R");
      const aliases = new Set<string>([imp, baseImp, `${baseImp}@100MHz`, `${baseImp}@100MHZ`].filter(Boolean));
      part = { lcsc, kind: "inductor", package: pkg, value: imp || cleanModel(name), aliases: [...aliases], spec: { function: "ferrite-bead" }, basic: true, verified: true, price: 0.02, description: `${pkg} 磁珠 ${imp} ${name}`.slice(0, 160) };
    } else if (/发光二极管/.test(desc) || /发光颜色:/.test(desc) || /^KT-\d/.test(name)) {
      const colorRaw = /发光颜色:([^;]+)/.exec(desc)?.[1]?.trim() ?? "";
      const colorMap: Record<string, string[]> = { 红: ["RED", "红"], 红翠绿: ["RED", "红"], 绿: ["GREEN", "绿"], 黄: ["YELLOW", "黄"], 蓝: ["BLUE", "蓝"], 白: ["WHITE", "白"], 橙: ["ORANGE", "橙"] };
      const colorAliases = colorMap[colorRaw] ?? (colorRaw ? [colorRaw] : []);
      const aliases = new Set<string>([model, name, mfr, ...colorAliases].filter(Boolean));
      part = { lcsc, kind: "diode", package: pkg, value: model || name, aliases: [...aliases], spec: { type: "LED", ...(colorRaw ? { color: colorRaw } : {}) }, basic: true, verified: true, price: 0.015, description: `${pkg} LED ${colorRaw || ""} ${name}`.slice(0, 160) };
    } else if ((/稳压器|LDO|线性稳压|降压|升压|DC-DC|DC\/DC|电压转换|输出极性:|输出电压:/.test(desc) || /稳压|LDO/.test(opType)) && !/稳压二极管/.test(desc) && !/电感|电阻|二极管/.test(desc)) {
      const aliases = new Set<string>([model, name, mfr].filter(Boolean));
      part = { lcsc, kind: "ic", package: pkg, value: model, aliases: [...aliases], spec: { function: /LDO|线性稳压/.test(desc) ? "LDO" : "regulator" }, basic: true, verified: true, price: 0.25, description: `${pkg} ${model} ${desc}`.slice(0, 160) };
    } else if (/MOSFET|场效应管|沟道|三极管|晶体管类型/.test(desc)) {
      const aliases = new Set<string>([model, name, mfr].filter(Boolean));
      part = { lcsc, kind: "other", package: pkg, value: model, aliases: [...aliases], spec: { type: /沟道/.test(desc) ? "MOSFET" : "BJT" }, basic: true, verified: true, price: 0.06, description: `${pkg} ${model} ${desc}`.slice(0, 160) };
    } else if ((/TVS|ESD|静电|二极管|二极管配置:|整流电流:|反向耐压|反向工作电压/.test(desc) || /TVS|二极管/.test(opType)) && !/隔离电压|输入类型:|负载电压/.test(desc)) {
      const t = /肖特基/.test(desc) ? "Schottky" : (/(^|;)\s*Type:TVS/i.test(opType) || /TVS|ESD|静电|反向工作电压/.test(desc)) ? "ESD/TVS" : /稳压/.test(desc) ? "Zener" : "diode";
      const aliases = new Set<string>([model, name, mfr].filter(Boolean));
      part = { lcsc, kind: "diode", package: pkg, value: model, aliases: [...aliases], spec: { type: t }, basic: true, verified: true, price: 0.03, description: `${pkg} ${model} ${desc}`.slice(0, 160) };
    } else if (/功率电感|电感|电感值:/.test(desc)) {
      const v = it.op["Value"] || /电感值:([^;]+)/.exec(desc)?.[1] || "";
      if (!v) continue;
      const aliases = new Set<string>([v, name, mfr].filter(Boolean));
      part = { lcsc, kind: "inductor", package: pkg, value: v.trim(), aliases: [...aliases], spec: { function: "power-inductor" }, basic: true, verified: true, price: 0.08, description: `${pkg} 电感 ${v} ${desc}`.slice(0, 160) };
    }
    if (!part) continue;
    if (part.value.length < 2 || part.value.length > 64) continue;
    candidates.push({ part, sourceQuery: special.wd });
    count++;
  }
  addedSpecialByCat.set(special.wd, count);
  if (count > 0) console.log(`  ${special.wd}: 加入 ${count - added} 条`);
}
console.log(`特殊器件匹配：${candidates.length - specialStart} 条，候选合计 ${candidates.length + dict.parts.length} 条`);

// 3) 官方 getByLcscIds 逐颗核验
function verifyAgainstOfficial(part: BasicPart, official: OfficialLite): string[] {
  const issues: string[] = [];
  const op = official.op;
  if (!isBasicClass(op["JLCPCB Part Class"] ?? "")) issues.push(`非基础库：${op["JLCPCB Part Class"] ?? "(空)"}`);
  if (normalizePackage(op["Supplier Footprint"] ?? "") !== normalizePackage(part.package)) issues.push(`封装不一致：${op["Supplier Footprint"] ?? ""} vs ${part.package}`);
  if (part.kind === "resistor") {
    const ohm = parseResistance(op["Value"] ?? "");
    if (ohm === null || part.spec.ohm === undefined || Math.abs(ohm - part.spec.ohm) > Math.max(ohm * 0.001, 0.001)) issues.push(`阻值不一致：${op["Value"] ?? ""}`);
    if (part.spec.tolerance !== undefined && normTol(op["Tolerance"] ?? "") !== normTol(part.spec.tolerance)) issues.push(`精度不一致：${op["Tolerance"] ?? ""}`);
    const pw = parsePowerW(op["Power(Watts)"] ?? "");
    if (part.spec.powerW !== undefined && pw !== null && Math.abs(pw - part.spec.powerW) > 0.0005) issues.push(`功率不一致：${op["Power(Watts)"] ?? ""}`);
  } else if (part.kind === "capacitor") {
    const f = parseCapacitance(op["Value"] ?? "");
    if (f === null || part.spec.capacitanceF === undefined || Math.abs(f - part.spec.capacitanceF) > Math.max(f * 0.05, 1e-15)) issues.push(`容值不一致：${op["Value"] ?? ""}`);
    if (part.spec.voltageV !== undefined) {
      const ov = parseVoltage(op["Voltage Rating"] ?? "") ?? parseVoltage(official.description);
      if (ov === null || Math.abs(ov - part.spec.voltageV) > 0.01) issues.push(`耐压不一致：${part.spec.voltageV}V vs ${op["Voltage Rating"] ?? official.description}`);
    }
    if (part.spec.dielectric !== undefined && (op["Temperature Coefficient"] ?? "").toUpperCase() !== String(part.spec.dielectric).toUpperCase()) issues.push(`介质不一致：${op["Temperature Coefficient"] ?? ""}`);
    if (part.spec.tolerance !== undefined && normTol(op["Tolerance"] ?? "") !== normTol(part.spec.tolerance)) issues.push(`精度不一致：${op["Tolerance"] ?? ""}`);
  } else {
    const haystack = `${official.name} ${op["Manufacturer Part"] ?? ""} ${op["LCSC Part Name"] ?? ""} ${official.description}`.toUpperCase();
    const keys = [part.value, ...(part.aliases ?? [])].map((k) => k.trim().toUpperCase()).filter(Boolean);
    if (!keys.some((k) => haystack.includes(k))) issues.push(`型号未命中：${part.value}`);
  }
  return issues;
}

const verifiedNew: BasicPart[] = [];
const dropped: { lcsc: string; value: string; kind: string; issues: string[] }[] = [];
const filteredCandidates = candidates.slice(0, Math.max(0, 300 - dict.parts.length));
console.log(`按总上限 300 截断前 ${candidates.length} 条 → 选取 ${filteredCandidates.length} 条新增候选`);

await client.withSession(project, async (session) => {
  for (let i = 0; i < filteredCandidates.length; i += 60) {
    const chunk = filteredCandidates.slice(i, i + 60);
    const codes = chunk.map((c) => c.part.lcsc);
    const raw = await client.invoke<{ items: OfficialLite[] }>(session, `
      const res = await eda.lib_Device.getByLcscIds(${JSON.stringify(codes)}, undefined, false);
      const pick = ${pickLiteExpr()};
      return { items: (res || []).map(pick) };
    `, { tag: "expand-verify", timeoutMs: 240_000 });
    const items: OfficialLite[] = [...(raw.items ?? [])];
    let byCode = new Map<string, OfficialLite>();
    for (const it of items) {
      const c = (it.op["Supplier Part"] ?? "").toUpperCase();
      if (c && !byCode.has(c)) byCode.set(c, it);
    }
    const missingCodes = codes.filter((c) => !byCode.has(c.toUpperCase()));
    for (const code of missingCodes) {
      const single = await client.invoke<{ items: OfficialLite[] }>(session, `
        const res = await eda.lib_Device.getByLcscIds(${JSON.stringify([code])}, undefined, false);
        const pick = ${pickLiteExpr()};
        return { items: (res || []).map(pick) };
      `, { tag: "expand-verify-one", timeoutMs: 60000 });
      for (const it of single.items ?? []) {
        const c = (it.op["Supplier Part"] ?? "").toUpperCase();
        if (c && !byCode.has(c)) byCode.set(c, it);
        if (c) items.push(it);
      }
    }
    for (const cand of chunk) {
      const off = byCode.get(cand.part.lcsc.toUpperCase());
      if (!off) {
        dropped.push({ lcsc: cand.part.lcsc, value: cand.part.value, kind: cand.part.kind, issues: ["官方查无此编号"] });
        continue;
      }
      const issues = verifyAgainstOfficial(cand.part, off);
      if (issues.length > 0) dropped.push({ lcsc: cand.part.lcsc, value: cand.part.value, kind: cand.part.kind, issues });
      else verifiedNew.push(cand.part);
    }
    console.log(`核验 ${Math.min(i + 60, filteredCandidates.length)}/${filteredCandidates.length}，通过 ${verifiedNew.length}，剔除 ${dropped.length}`);
  }
}, { timeoutMs: 900_000 });

const merged = [...dict.parts];
for (const part of verifiedNew) if (!merged.some((p) => p.lcsc.toUpperCase() === part.lcsc.toUpperCase())) merged.push(part);
merged.sort((a, b) => a.kind.localeCompare(b.kind) || a.package.localeCompare(b.package, "en", { numeric: true }) || a.value.localeCompare(b.value, "en", { numeric: true }));
const counts: Record<string, number> = {};
for (const p of merged) counts[p.kind] = (counts[p.kind] ?? 0) + 1;
console.log(`最终 ${merged.length} 条（${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join("，")}）`);
if (dropped.length > 0) for (const d of dropped) console.log(`[剔除] ${d.lcsc} ${d.value} (${d.kind}): ${d.issues.join("；")}`);

mkdirSync(resolve("data/tmp"), { recursive: true });
writeFileSync(
  reportPath,
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      before: dict.parts.length,
      after: merged.length,
      added: verifiedNew,
      dropped,
      counts,
    },
    null,
    2,
  ),
  "utf8",
);
console.log(`报告：${reportPath}`);

if (write) {
  const next: BasicPartDictionary = {
    ...dict,
    updatedAt: new Date().toISOString().slice(0, 10),
    source: "official-verified: LIB_Device.getByLcscIds (lceda-pro 4.1.128)",
    disclaimer:
      "所有条目已通过本机官方客户端 LIB_Device.getByLcscIds 逐颗核验（verified=true 表示器件名称/封装/规格/基础库属性与官方客户端一致）；price 为按封装与类型的估算参考单价（接口未返回价格），下单前请在立创商城/嘉立创 SMT 页面确认价格与库存。",
    parts: merged,
  };
  writeFileSync(dictPath, JSON.stringify(next, null, 2) + "\n", "utf8");
  console.log(`已写入 ${dictPath}：${merged.length} 条`);
}
