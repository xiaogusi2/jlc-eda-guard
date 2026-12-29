/**
 * 立创基础库字典：装载 data/jlc-basic-parts.json，提供按「类型 + 封装 + 值」的平替匹配。
 *
 * 字典是数据，不是逻辑：编号/价格需要与立创商城核对（见文件内 disclaimer 与 verified 标记）。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ComponentIR, ComponentKind } from "../eprj3/types.js";
import { parseResistance } from "../rules/util.js";

export interface BasicPartSpec {
  ohm?: number;
  tolerance?: string;
  powerW?: number;
  capacitanceF?: number;
  voltageV?: number;
  dielectric?: string;
  [key: string]: string | number | undefined;
}

export interface BasicPart {
  lcsc: string;
  kind: ComponentKind;
  package: string;
  value: string;
  /** 可替代的别名（如 LED 的 RED/红、二极管的型号写法），用于型号类匹配 */
  aliases?: string[];
  spec: BasicPartSpec;
  basic: boolean;
  verified: boolean;
  price: number;
  description: string;
}

export interface BasicPartDictionary {
  schemaVersion: number;
  source: string;
  updatedAt: string;
  currency: string;
  disclaimer: string;
  assumptions: {
    smtChangeoverFeePerPart: number;
    changeoverFeeNote: string;
    priceBasis: string;
  };
  parts: BasicPart[];
}

export function loadDictionary(path?: string): BasicPartDictionary {
  // 以本模块位置定位仓库根目录（src/bom 与编译后的 dist/bom 到根目录都是 ../../），
  // 不依赖启动时的工作目录，避免从临时目录或其它目录调用时找不到字典。
  const file = path ?? fileURLToPath(new URL("../../data/jlc-basic-parts.json", import.meta.url));
  const raw = readFileSync(file, "utf8");
  const parsed = JSON.parse(raw) as BasicPartDictionary;
  if (!Array.isArray(parsed.parts)) throw new Error(`字典格式错误：${file} 缺少 parts 数组`);
  return parsed;
}

/** 从封装名里提取归一化封装（0402 / 0603 / SOT-223 …）。 */
export function normalizePackage(footprint: string): string {
  const upper = footprint.toUpperCase();
  // 允许 "R0402" / "C0603" 这类前缀写法：不能依赖 \b（R 与 0 之间无词边界）
  const match =
    /(0201|0402|0603|0805|1206|1210|SMD(?:1612|2016|2520|3215|3225|5032|7050)|HC-?49S|SOT-23|SOT-223|SOT-89|SOD-123|SOD-323|SOD-523|SMA|SMB|SMC|TO-252|TO-220|TO-263|SOP-8|ESOP-8|DIP-8|SOT-323|SOT-523|SOT-363)/.exec(
      upper,
    );
  return match?.[1] ?? footprint.trim().toUpperCase();
}

/** 电容值解析：100nF / 1uF / 10pF / 4u7 → 法拉。 */
export function parseCapacitance(value: string): number | null {
  const text = value.trim().replace(/\s+/g, "").replace(/μ/gi, "u");
  const match = /^(\d+(?:[.,]\d+)?)([pnu]?)[fF]$/i.exec(text);
  if (match) {
    const amount = Number.parseFloat((match[1] ?? "").replace(",", "."));
    if (!Number.isFinite(amount)) return null;
    const unit = (match[2] ?? "").toLowerCase();
    const scale = unit === "u" ? 1e-6 : unit === "n" ? 1e-9 : unit === "p" ? 1e-12 : 1;
    return amount * scale;
  }
  // 4u7 这种中间单位写法
  const compact = /^(\d+)[pnur](\d+)$/i.exec(text);
  if (compact) {
    const whole = Number.parseInt(compact[1] ?? "0", 10);
    const frac = Number.parseInt(compact[2] ?? "0", 10) / 10;
    const unit = text.replace(/^[0-9]+/i, "").charAt(0).toLowerCase();
    const scale = unit === "u" ? 1e-6 : unit === "n" ? 1e-9 : unit === "p" ? 1e-12 : 1;
    return (whole + frac) * scale;
  }
  return null;
}

export interface SubstitutionMatch {
  part: BasicPart;
  reason: string;
}

/**
 * 为某个器件找同类型、同封装、电气规格兼容的基础库平替。
 * 只在能证明兼容时返回匹配，否则返回 null（宁缺毋滥）。
 */
export function findSubstitute(dictionary: BasicPartDictionary, component: ComponentIR): SubstitutionMatch | null {
  const pkg = normalizePackage(component.footprint || component.name);
  const candidates = dictionary.parts.filter(
    (part) => part.basic && part.kind === component.kind && normalizePackage(part.package) === pkg,
  );
  if (candidates.length === 0) return null;

  if (component.kind === "resistor") {
    const ohm = parseResistance(component.value);
    if (ohm === null) return null;
    const hit = candidates.find((part) => {
      const candidateOhm = part.spec.ohm ?? parseResistance(part.value);
      return candidateOhm !== null && candidateOhm !== undefined && Math.abs(candidateOhm - ohm) <= Math.max(ohm * 0.01, 0.01);
    });
    if (!hit) return null;
    return { part: hit, reason: `同封装 ${pkg}、同阻值 ${component.value} 的基础库电阻` };
  }

  if (component.kind === "capacitor") {
    const farad = parseCapacitance(component.value);
    if (farad === null) return null;
    const hit = candidates.find((part) => {
      const candidateFarad = part.spec.capacitanceF ?? parseCapacitance(part.value);
      if (candidateFarad === undefined || candidateFarad === null) return false;
      return Math.abs(candidateFarad - farad) <= farad * 0.05;
    });
    if (!hit) return null;
    return { part: hit, reason: `同封装 ${pkg}、同容值 ${component.value} 的基础库电容` };
  }

  // 其他类型（二极管/LED/稳压器）：值、器件名或器件库名命中型号或别名才算兼容
  const haystack = `${component.value} ${component.name} ${component.device}`.toUpperCase();
  if (!haystack.trim()) return null;
  const hit = candidates.find((part) => {
    const keys = [part.value, ...(part.aliases ?? [])].map((k) => k.trim().toUpperCase()).filter(Boolean);
    return keys.some((key) => haystack.includes(key));
  });
  if (!hit) return null;
  return { part: hit, reason: `同封装 ${pkg}、型号/别名命中 ${component.value || component.name || component.device} 的基础库器件` };
}

export function isBasicClass(lcscClass: string): boolean {
  return /basic/i.test(lcscClass);
}

export function isExtendedClass(lcscClass: string): boolean {
  return /extended/i.test(lcscClass);
}
