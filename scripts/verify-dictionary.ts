/**
 * 一次性核验脚本：用官方客户端 LIB_Device.getByLcscIds 查询 data/jlc-basic-parts.json
 * 中的每个立创 C 编号，核对器件名称、封装、规格参数与是否属于基础库。
 *
 * 用法：
 *   npx tsx scripts/verify-dictionary.ts            # 只核验，输出 data/tmp/lcsc-verify.json
 *   npx tsx scripts/verify-dictionary.ts --write    # 核验并把 verified 回写为核验结果（一致为 true）
 *
 * 有任一不匹配/查无条目时以退出码 1 结束。
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { LcedaClient } from "../src/eda-bridge/client.js";
import { normalizePackage, parseCapacitance, isBasicClass, type BasicPart } from "../src/bom/dictionary.js";
import { parseResistance } from "../src/rules/util.js";

interface OfficialDevice {
  name?: string;
  description?: string;
  footprint?: { name?: string };
  otherProperty?: Record<string, string | undefined>;
}

interface CheckResult {
  lcsc: string;
  found: boolean;
  matchCount: number;
  official?: {
    name?: string;
    manufacturerPart?: string;
    lcscPartName?: string;
    package?: string;
    value?: string;
    partClass?: string;
  };
  checks: Record<string, boolean>;
  issues: string[];
}

const dictPath = resolve("data/jlc-basic-parts.json");
const dict = JSON.parse(readFileSync(dictPath, "utf8")) as {
  updatedAt?: string;
  source?: string;
  disclaimer?: string;
  parts: BasicPart[];
};
const write = process.argv.includes("--write");
const codes = dict.parts.map((p) => p.lcsc);

const client = new LcedaClient({ workDir: resolve("data/tmp") });
const project = resolve("_test/demo/示例工程_快速入门.eprj3");
// 接口单次查询数量有限（210 条时最后一条会查无），分批核验
const items = await client.withSession(project, async (session) => {
  const all: OfficialDevice[] = [];
  for (let i = 0; i < codes.length; i += 60) {
    const chunk = codes.slice(i, i + 60);
    // 冷启动即可用，不依赖系统库列表就绪
    const part = await client.invoke<OfficialDevice[]>(session, `
const res = await eda.lib_Device.getByLcscIds(${JSON.stringify(chunk)}, undefined, false);
return res;
`, { tag: "verify-dict", timeoutMs: 180000 });
    all.push(...part);
    // 官方接口大批量查询偶发漏返回 1 条，对缺失编号单条重查
    const gotCodes = new Set(part.map((d) => String(d.otherProperty?.["Supplier Part"] ?? "").toUpperCase()));
    for (const code of chunk) {
      if (gotCodes.has(code.toUpperCase())) continue;
      const one = await client.invoke<OfficialDevice[]>(session, `
const res = await eda.lib_Device.getByLcscIds(${JSON.stringify([code])}, undefined, false);
return res;
`, { tag: "verify-dict-one", timeoutMs: 60000 });
      all.push(...one);
    }
  }
  return all;
}, { timeoutMs: 600000 });
if (!Array.isArray(items)) throw new Error("getByLcscIds 返回不是数组：" + JSON.stringify(items).slice(0, 300));

const byCode = new Map<string, OfficialDevice[]>();
for (const item of items) {
  const code = String(item.otherProperty?.["Supplier Part"] ?? "").trim().toUpperCase();
  if (!code) continue;
  const list = byCode.get(code) ?? [];
  list.push(item);
  byCode.set(code, list);
}

function parseVoltage(text: string): number | null {
  const m = /([0-9]*\.?[0-9]+)\s*V/.exec(text);
  return m ? Number(m[1]) : null;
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

const results: CheckResult[] = [];

for (const part of dict.parts) {
  const list = byCode.get(part.lcsc.toUpperCase()) ?? [];
  if (list.length === 0) {
    results.push({ lcsc: part.lcsc, found: false, matchCount: 0, checks: {}, issues: ["官方客户端查无此编号"] });
    continue;
  }
  const item = list[0]!;
  const op = item.otherProperty ?? {};
  const desc = String(item.description ?? "");
  const officialName = String(item.name ?? "");
  const officialPackage = String(op["Supplier Footprint"] ?? "").trim();
  const officialValue = String(op["Value"] ?? "").trim();
  const partClass = String(op["JLCPCB Part Class"] ?? "").trim();
  const issues: string[] = [];
  const checks: Record<string, boolean> = {};

  const check = (name: string, ok: boolean, message: string): void => {
    checks[name] = ok;
    if (!ok) issues.push(message);
  };

  check(
    "package",
    normalizePackage(officialPackage) === normalizePackage(part.package),
    `封装不一致：字典 ${part.package}，官方 ${officialPackage || "(空)"}`,
  );
  check(
    "basic",
    part.basic === isBasicClass(partClass),
    `基础库标记不一致：字典 basic=${String(part.basic)}，官方 JLCPCB Part Class=${partClass || "(空)"}`,
  );

  if (part.kind === "resistor") {
    const officialOhm = parseResistance(officialValue);
    check(
      "resistance",
      officialOhm !== null && part.spec.ohm !== undefined && Math.abs(officialOhm - part.spec.ohm) <= Math.max(officialOhm * 0.001, 0.001),
      `阻值不一致：字典 ${part.value}${part.spec.ohm !== undefined ? ` (${part.spec.ohm}Ω)` : ""}，官方 ${officialValue || "(空)"}`,
    );
    const officialTol = normTol(op["Tolerance"] ?? "");
    if (part.spec.tolerance !== undefined) {
      check("tolerance", normTol(officialTol) === normTol(part.spec.tolerance), `精度不一致：字典 ${part.spec.tolerance}，官方 ${op["Tolerance"] ?? "(空)"}`);
    }
    const officialPower = parsePowerW(String(op["Power(Watts)"] ?? ""));
    if (part.spec.powerW !== undefined && officialPower !== null) {
      check("power", Math.abs(officialPower - part.spec.powerW) <= 0.0005, `功率不一致：字典 ${part.spec.powerW}W，官方 ${op["Power(Watts)"]}`);
    }
  } else if (part.kind === "capacitor") {
    const officialF = parseCapacitance(officialValue);
    check(
      "capacitance",
      officialF !== null && part.spec.capacitanceF !== undefined && Math.abs(officialF - part.spec.capacitanceF) <= Math.max(officialF * 0.05, 1e-15),
      `容值不一致：字典 ${part.value}，官方 ${officialValue || "(空)"}`,
    );
    const vText = String(op["Voltage Rating"] ?? "") || desc;
    const officialV = parseVoltage(vText);
    if (part.spec.voltageV !== undefined) {
      check("voltage", officialV !== null && Math.abs(officialV - part.spec.voltageV) <= 0.01, `耐压不一致：字典 ${part.spec.voltageV}V，官方 ${vText}`);
    }
    if (part.spec.dielectric !== undefined) {
      const officialDie = String(op["Temperature Coefficient"] ?? "").toUpperCase();
      check("dielectric", officialDie === String(part.spec.dielectric).toUpperCase(), `介质不一致：字典 ${part.spec.dielectric}，官方 ${op["Temperature Coefficient"] ?? "(空)"}`);
    }
    if (part.spec.tolerance !== undefined) {
      check("tolerance", normTol(op["Tolerance"] ?? "") === normTol(part.spec.tolerance), `精度不一致：字典 ${part.spec.tolerance}，官方 ${op["Tolerance"] ?? "(空)"}`);
    }
  } else {
    // 二极管 / LED / 稳压器等：型号名、制造商型号或别名字符串命中官方记录
    const haystack = `${officialName} ${String(op["Manufacturer Part"] ?? "")} ${String(op["LCSC Part Name"] ?? "")} ${desc}`.toUpperCase();
    const keys = [part.value, ...(part.aliases ?? [])].map((k) => k.trim().toUpperCase()).filter(Boolean);
    check(
      "partNumber",
      keys.some((key) => haystack.includes(key)),
      `型号未命中：字典 ${part.value}，官方器件名 ${officialName || "(空)"}`,
    );
  }

  results.push({
    lcsc: part.lcsc,
    found: true,
    matchCount: list.length,
    official: {
      name: officialName,
      manufacturerPart: op["Manufacturer Part"],
      lcscPartName: op["LCSC Part Name"],
      package: officialPackage,
      value: officialValue,
      partClass,
    },
    checks,
    issues,
  });
}

mkdirSync(resolve("data/tmp"), { recursive: true });
writeFileSync(
  resolve("data/tmp/lcsc-verify.json"),
  JSON.stringify({ generatedAt: new Date().toISOString(), codes, results, raw: items }, null, 2),
  "utf8",
);

const ok = results.filter((r) => r.found && r.issues.length === 0);
const bad = results.filter((r) => r.found && r.issues.length > 0);
const missing = results.filter((r) => !r.found);
console.log(`共 ${results.length} 条：完全一致 ${ok.length}，需修正 ${bad.length}，查无 ${missing.length}`);
for (const r of bad) {
  console.log(`[需修正] ${r.lcsc} ${r.official?.name} | pkg=${r.official?.package} | val=${r.official?.value} | ${r.official?.partClass}`);
  for (const issue of r.issues) console.log(`  - ${issue}`);
}
for (const r of missing) console.log(`[查无] ${r.lcsc}`);
console.log(`详细结果：${resolve("data/tmp/lcsc-verify.json")}`);

if (write) {
  const byResult = new Map(results.map((r) => [r.lcsc, r]));
  for (const part of dict.parts) {
    const r = byResult.get(part.lcsc);
    part.verified = Boolean(r && r.found && r.issues.length === 0);
  }
  dict.updatedAt = new Date().toISOString().slice(0, 10);
  dict.source = "official-verified: LIB_Device.getByLcscIds (lceda-pro 4.1.128)";
  dict.disclaimer =
    "所有条目已通过本机官方客户端 LIB_Device.getByLcscIds 逐颗核验（verified=true 表示器件名称/封装/规格/基础库属性与官方客户端一致）；price 仍为千片参考单价（接口未返回价格），下单前请在立创商城/嘉立创 SMT 页面确认价格与库存。";
  writeFileSync(dictPath, JSON.stringify(dict, null, 2) + "\n", "utf8");
  console.log(`已回写 ${dictPath}：verified=true ${ok.length} 条，false ${results.length - ok.length} 条`);
}

if (bad.length > 0 || missing.length > 0) process.exitCode = 1;
