/**
 * ProjectIR 提取器：一个 .eprj3 -> 一份与 EDA 无关的标准中间表示。
 *
 * 数据来源全部走官方 API（一次会话、一次 invoke）：
 *   - 网表 JLCEDA JSON：器件属性（位号/值/封装/立创编号）+ 每个引脚的网络
 *   - 原理图画布遍历：位号 -> 图页映射
 *   - 官方 DRC：原理图 sch_Drc.check + PCB pcb_Drc.checkDetailed
 *   - PCB 画布：器件坐标 + 焊盘坐标/网络
 *
 * 单位：PCB 侧原生单位是 mil，这里统一换算成 mm（×0.0254）。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { LcedaClient, LcedaSession } from "../eda-bridge/client.js";
import { projectFingerprint } from "../core/project-scope.js";
import type { SnapshotOptions } from "../core/project-scope.js";
import { buildExtractionScript } from "./extract-script.js";
import type {
  ComponentIR,
  ComponentKind,
  DrcSeverity,
  NetIR,
  PcbComponentIR,
  PinNetIR,
  ProjectIR,
  SchematicDrcIssueIR,
} from "./types.js";

const MIL_TO_MM = 0.0254;

// ---------------------------------------------------------------------------
// 原始返回结构（与 extract-script.ts 保持一致）
// ---------------------------------------------------------------------------

export interface RawSchematicPage {
  name: string;
  uuid: string;
  designators: string[];
  drc: RawSchDrc[];
  drcError: string | null;
}

export interface RawSchDrc {
  type?: string;
  rule?: string;
  primitives?: Array<{ primitiveId?: string; sheet?: string; name?: string }>;
}

export interface RawPcbDrc {
  state?: string;
  totalCount?: number;
  violations?: Array<{
    ruleName?: string;
    errorType?: string;
    explanation?: string;
    position?: { x?: number; y?: number };
    globalIndex?: string;
    obj1?: string;
    obj1Type?: string;
    obj2?: string;
    obj2Type?: string;
  }>;
  error?: string;
}

export interface RawExtraction {
  project: { friendlyName?: string; name?: string; uuid?: string; description?: string };
  pages: RawSchematicPage[];
  files: { netlist?: boolean; bom?: boolean };
  pcb: {
    name: string;
    uuid: string;
    components: Array<{
      designator: string;
      name: string;
      layer: number;
      x: number;
      y: number;
      rotation: number;
      pads: Array<{ primitiveId: string; padNumber: string; x: number; y: number; net: string }>;
    }>;
    drc: RawPcbDrc;
  } | null;
  warnings: string[];
}

export interface NetlistPin {
  name?: string;
  number?: string;
  net?: string;
}

export interface NetlistComponent {
  props?: Record<string, string>;
  pinInfoMap?: Record<string, NetlistPin>;
}

export interface NetlistFile {
  components?: Record<string, NetlistComponent>;
}

export interface ExtractOptions {
  /** 缓存目录，默认 <workDir>/ir-cache */
  cacheDir?: string;
  /** 不读缓存 */
  noCache?: boolean;
  /** 会话超时（毫秒） */
  timeoutMs?: number;
  /** 提取进度回调（打印到 stderr 用） */
  onProgress?: (message: string) => void;
  /** 目录范围/预算选项（与快照备份一致；--force-backup 时 allowWide=true 才允许对大目录建缓存） */
  scope?: SnapshotOptions;
}

/** 缓存 schema 版本：读取时版本不符或 sourcePath 不一致直接丢弃重提。 */
export const IR_CACHE_SCHEMA_VERSION = 2;

interface CachedIrFile extends ExtractResult {
  schemaVersion: number;
  sourcePath: string;
}

export interface ExtractResult {
  ir: ProjectIR;
  /** 本次使用的网表 JSON 路径（调试用） */
  netlistPath: string;
  cachePath: string;
  fromCache: boolean;
}

// ---------------------------------------------------------------------------
// 主入口
// ---------------------------------------------------------------------------

export async function extractProjectIR(
  client: LcedaClient,
  projectPath: string,
  options: ExtractOptions = {},
): Promise<ExtractResult> {
  const absPath = resolve(projectPath);
  if (!existsSync(absPath)) throw new Error(`工程文件不存在：${absPath}`);

  const cacheDir = options.cacheDir ?? join(client.workDir, "ir-cache");
  let fingerprint: string | null = null;
  try {
    fingerprint = projectFingerprint(absPath, options.scope);
  } catch (error) {
    options.onProgress?.(`[ir] 跳过缓存（${(error as Error).message}）`);
  }
  const cachePath = fingerprint ? cacheKeyPath(absPath, fingerprint, cacheDir) : "";
  if (!options.noCache && cachePath && existsSync(cachePath)) {
    try {
      const cached = JSON.parse(readFileSync(cachePath, "utf8")) as Partial<CachedIrFile>;
      if (
        cached.schemaVersion === IR_CACHE_SCHEMA_VERSION &&
        cached.sourcePath === absPath &&
        cached.ir &&
        Array.isArray(cached.ir.components) &&
        Array.isArray(cached.ir.nets)
      ) {
        options.onProgress?.(`[ir] 命中缓存 ${cachePath}`);
        return {
          ir: cached.ir,
          netlistPath: cached.netlistPath ?? "",
          cachePath,
          fromCache: true,
        };
      }
      options.onProgress?.("[ir] 缓存 schemaVersion / sourcePath 不匹配，丢弃并重新提取");
    } catch {
      options.onProgress?.("[ir] 缓存文件损坏，丢弃并重新提取");
    }
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const netlistPath = join(client.workDir, `netlist-${stamp}.json`);
  const bomPath = join(client.workDir, `bom-${stamp}.csv`);

  const script = buildExtractionScript({
    netlistPath: toPosix(netlistPath),
    bomPath: toPosix(bomPath),
    readyTimeoutMs: 90_000,
  });

  options.onProgress?.("[ir] 打开工程并提取（单会话）…");
  const raw = await client.withSession(
    absPath,
    async (session: LcedaSession) => {
      return await client.invoke<RawExtraction>(session, script, { timeoutMs: options.timeoutMs ?? 180_000, tag: "extract" });
    },
    { headless: true, timeoutMs: 120_000 },
  );

  if (!raw.files.netlist || !existsSync(netlistPath)) {
    throw new Error(`网表导出失败（files.netlist=${String(raw.files.netlist)}）：${raw.warnings.join("; ") || "无更多信息"}`);
  }

  const netlist = JSON.parse(readFileSync(netlistPath, "utf8").replace(/^\uFEFF/, "")) as NetlistFile;
  const ir = buildProjectIR(absPath, raw, netlist);

  // 提取后再算一次指纹：若打开/保存过程中工程文件被 EDA 修改，缓存键必须对应提取后的内容
  let finalFingerprint: string | null = fingerprint;
  try {
    finalFingerprint = projectFingerprint(absPath, options.scope);
  } catch (error) {
    options.onProgress?.(`[ir] 提取后跳过缓存（${(error as Error).message}）`);
    finalFingerprint = null;
  }
  if (finalFingerprint !== fingerprint && cachePath && existsSync(cachePath)) {
    try {
      rmSync(cachePath, { force: true });
    } catch {
      /* ignore */
    }
  }
  const finalCachePath = finalFingerprint ? cacheKeyPath(absPath, finalFingerprint, cacheDir) : "";
  const result: ExtractResult = { ir, netlistPath, cachePath: finalCachePath, fromCache: false };
  if (finalCachePath) {
    mkdirSync(cacheDir, { recursive: true });
    const cacheFile: CachedIrFile = {
      ...result,
      schemaVersion: IR_CACHE_SCHEMA_VERSION,
      sourcePath: absPath,
    };
    writeFileSync(finalCachePath, JSON.stringify(cacheFile, null, 2), "utf8");
  }
  options.onProgress?.(
    `[ir] 完成：${ir.components.length} 器件 / ${ir.nets.length} 网络 / 缓存 ${finalCachePath || "（未启用）"}`,
  );
  return result;
}

// ---------------------------------------------------------------------------
// 组装
// ---------------------------------------------------------------------------

export function buildProjectIR(sourcePath: string, raw: RawExtraction, netlist: NetlistFile): ProjectIR {
  const pages = raw.pages ?? [];
  const pageOf = new Map<string, string>();
  for (const page of pages) {
    for (const designator of page.designators ?? []) {
      // 同一器件多单元会重复出现，保留第一次出现的图页
      if (!pageOf.has(designator)) pageOf.set(designator, page.name);
    }
  }

  const components: ComponentIR[] = [];
  const nets = new Map<string, PinNetIR[]>();
  const netlistComponents = netlist.components ?? {};

  for (const [netlistId, component] of Object.entries(netlistComponents)) {
    const props = component.props ?? {};
    const designator = (props["Designator"] ?? "").trim();
    const name = props["Name"] ?? "";
    const device = props["DeviceName"] ?? "";
    const value = (props["Value"] ?? "").trim();
    const kind = inferKind(designator, device || name, props["FootprintName"] ?? "");

    components.push({
      designator,
      name: name || device,
      value,
      footprint: props["FootprintName"] ?? props["Footprint"] ?? "",
      supplierPart: (props["Supplier Part"] ?? "").trim(),
      manufacturerPart: (props["Manufacturer Part"] ?? "").trim(),
      manufacturer: (props["Manufacturer"] ?? "").trim(),
      lcscClass: (props["JLCPCB Part Class"] ?? "").trim(),
      device,
      description: (props["Description"] ?? "").trim(),
      page: pageOf.get(designator) ?? null,
      addIntoBom: (props["Add into BOM"] ?? "").toLowerCase() === "yes",
      convertToPcb: (props["Convert to PCB"] ?? "").toLowerCase() === "yes",
      kind,
      netlistId,
    });

    for (const [pinNumber, pin] of Object.entries(component.pinInfoMap ?? {})) {
      const netName = (pin.net ?? "").trim();
      if (!netName) continue;
      const entry: PinNetIR = {
        ref: `${designator}.${pin.number ?? pinNumber}`,
        designator,
        pinNumber: pin.number ?? pinNumber,
        pinName: (pin.name ?? "").trim(),
      };
      const bucket = nets.get(netName);
      if (bucket) bucket.push(entry);
      else nets.set(netName, [entry]);
    }
  }

  // 网表里没有 Designator 的记录无法归位，直接丢弃但不静默
  const dropped = components.filter((c) => c.designator === "").length;
  const warnings = [...(raw.warnings ?? [])];
  if (dropped > 0) warnings.push(`网表里有 ${String(dropped)} 条记录缺少位号，已忽略`);

  const componentsClean = components.filter((c) => c.designator !== "").sort(byDesignator);

  const netList: NetIR[] = [...nets.entries()]
    .map(([name, connections]) => ({ name, connections: connections.slice().sort((a, b) => a.ref.localeCompare(b.ref, "en")) }))
    .sort((a, b) => a.name.localeCompare(b.name, "en"));

  const pcbComponents: PcbComponentIR[] = (raw.pcb?.components ?? [])
    .map((c) => ({
      designator: c.designator,
      name: c.name,
      layer: c.layer,
      x: roundMm(c.x),
      y: roundMm(c.y),
      rotation: c.rotation ?? 0,
      pads: (c.pads ?? []).map((p) => ({
        primitiveId: p.primitiveId ?? "",
        padNumber: p.padNumber,
        x: roundMm(p.x),
        y: roundMm(p.y),
        net: (p.net ?? "").trim(),
      })),
    }))
    .sort(byDesignator);

  const padByPrimitiveId = new Map<string, { designator: string; padNumber: string; net: string }>();
  for (const comp of pcbComponents) {
    for (const pad of comp.pads) {
      if (pad.primitiveId) padByPrimitiveId.set(pad.primitiveId, { designator: comp.designator, padNumber: pad.padNumber, net: pad.net });
    }
  }
  const resolvePad = (primitiveId: string | undefined) => {
    if (!primitiveId) return null;
    return padByPrimitiveId.get(primitiveId) ?? null;
  };

  return {
    projectMeta: {
      name: raw.project.friendlyName || raw.project.name || basename(sourcePath, ".eprj3"),
      uuid: raw.project.uuid ?? null,
      sourcePath,
      extractedAt: new Date().toISOString(),
      schematicPages: pages.map((p) => ({ name: p.name, uuid: p.uuid })),
      pcb: raw.pcb ? { name: raw.pcb.name, uuid: raw.pcb.uuid } : null,
      boards: raw.pcb
        ? [{ name: raw.pcb.name, pcbUuid: raw.pcb.uuid }]
        : [],
    },
    components: componentsClean,
    nets: netList,
    pcb: { components: pcbComponents },
    nativeDrc: {
      schematic: collectSchematicDrc(pages),
      pcb: (raw.pcb?.drc?.violations ?? []).map((v) => {
        const padRef = resolvePad(v.obj1);
        const padRef2 = resolvePad(v.obj2);
        const designators = unique([padRef?.designator, padRef2?.designator].filter((d): d is string => Boolean(d)));
        return {
          severity: pcbSeverity(v.errorType ?? ""),
          rule: v.ruleName ?? "",
          errorType: v.errorType ?? "",
          explanation: v.explanation ?? "",
          position: { x: roundMm(v.position?.x ?? 0), y: roundMm(v.position?.y ?? 0) },
          designators,
          globalIndex: v.globalIndex ?? "",
          obj1: v.obj1 ?? "",
          obj1Type: v.obj1Type ?? "",
          obj2: v.obj2 ?? "",
          obj2Type: v.obj2Type ?? "",
          padRef,
          padRef2,
        };
      }),
      pcbState: raw.pcb?.drc?.state === "passed" ? "passed" : raw.pcb?.drc?.state === "failed" ? "failed" : "unknown",
      warnings,
    },
  };
}

function collectSchematicDrc(pages: RawSchematicPage[]): SchematicDrcIssueIR[] {
  const issues: SchematicDrcIssueIR[] = [];
  const pageByUuid = new Map(pages.map((p) => [p.uuid, p]));
  const seen = new Set<string>();
  for (const page of pages) {
    for (const item of page.drc ?? []) {
      const rawPrimitives = item.primitives ?? [];
      const primitives = rawPrimitives.map((p) => p.name ?? "").filter(Boolean);
      // 官方 sch_Drc 返回的是全工程结果，每条 primitive 带所属图页 uuid（sheet）。
      // 优先用它归属图页，避免把报错记到当前激活页；同一 DRC 结果跨页重复出现时按 primitiveId 去重。
      const sheetUuid = rawPrimitives.map((p) => p.sheet ?? "").find((s) => s !== "") ?? "";
      const owner = sheetUuid ? pageByUuid.get(sheetUuid) : undefined;
      const key = [
        item.rule ?? "",
        item.type ?? "",
        owner?.uuid ?? page.uuid,
        ...rawPrimitives.map((p) => p.primitiveId ?? p.name ?? ""),
      ].join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      issues.push({
        page: owner?.name ?? page.name,
        pageUuid: owner?.uuid ?? page.uuid,
        severity: schSeverity(item.type ?? ""),
        rule: item.rule ?? "",
        rawType: item.type ?? "",
        designators: unique(primitives.map(designatorFromPrimitiveName).filter((d): d is string => Boolean(d))),
        primitives,
      });
    }
  }
  return issues;
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

function schSeverity(raw: string): DrcSeverity {
  const lowered = raw.toLowerCase();
  if (lowered.includes("error")) return "error";
  if (lowered.includes("warn")) return "warn";
  return "info";
}

function pcbSeverity(errorType: string): DrcSeverity {
  const lowered = errorType.toLowerCase();
  if (lowered.includes("warning") || lowered.includes("warn")) return "warn";
  return "error";
}

/** "U1($1I4682)" -> "U1"；"VCC_IN($1I4580)" -> null（网络标识不是器件） */
function designatorFromPrimitiveName(name: string): string | null {
  const match = /^([A-Za-z]+[0-9]+)\s*[(（]/.exec(name.trim());
  return match ? (match[1] ?? null) : null;
}

function inferKind(designator: string, device: string, footprint: string): ComponentKind {
  const prefix = (/^[A-Za-z]+/.exec(designator)?.[0] ?? "").toUpperCase();
  const haystack = `${device} ${footprint}`.toLowerCase();
  if (prefix === "R") return "resistor";
  if (prefix === "C") return "capacitor";
  if (prefix === "L" || prefix === "FB") return "inductor";
  if (prefix === "D" || prefix === "LED" || prefix === "ZD") return "diode";
  if (prefix === "U" || prefix === "IC") return "ic";
  if (/^(P|J|CN|CON|DC|USB|XH|PH)\d*$/.test(prefix)) return "connector";
  if (haystack.includes("res")) return "resistor";
  if (haystack.includes("cap")) return "capacitor";
  return "other";
}

function roundMm(mil: number): number {
  return Math.round(mil * MIL_TO_MM * 10_000) / 10_000;
}

function byDesignator(a: { designator: string }, b: { designator: string }): number {
  return a.designator.localeCompare(b.designator, "en", { numeric: true });
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

export function cacheKeyPath(projectPath: string, fingerprint: string, cacheDir: string): string {
  const safe = basename(projectPath).replace(/[^A-Za-z0-9._-]/g, "_");
  return join(cacheDir, `${safe}-${fingerprint}.json`);
}

function toPosix(path: string): string {
  return path.replace(/\\/g, "/");
}
