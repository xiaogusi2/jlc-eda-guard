/** ECO 执行：快照 → 前后截图 → 逐条补丁执行 → 返回证据。 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { LcedaClient, LcedaSession } from "../eda-bridge/client.js";
import { toCliPath } from "../eda-bridge/client.js";
import { assertSafeEcoPlan } from "../core/constraints.js";
import { assertProjectScope, snapshotCopyFilter, type SnapshotOptions } from "../core/project-scope.js";
import type { ProjectIR } from "../eprj3/types.js";
import { buildAddResistorPatchScript, buildPcbSyncScript, buildPropertyPatchScript, buildScreenshotScript } from "./scripts.js";
import type { EcoApplyResult, EcoPatch, EcoPatchResult, EcoPcbSyncResult, EcoPlan, EcoSnapshot } from "./types.js";
import { isZipBuffer, readZipEntries } from "./zip.js";

export type { SnapshotOptions } from "../core/project-scope.js";

export const DEFAULT_SNAPSHOT_KEEP = 20;

/** 按修改时间保留最近 keep 份备份，返回被清理的目录名。 */
export function pruneSnapshots(backupRoot: string, options: { keep?: number } = {}): string[] {
  const keep = Math.max(0, Math.floor(options.keep ?? DEFAULT_SNAPSHOT_KEEP));
  if (!existsSync(backupRoot)) return [];
  const dirs = readdirSync(backupRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const full = join(backupRoot, entry.name);
      return { name: entry.name, full, mtimeMs: statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  const removed: string[] = [];
  for (const dir of dirs.slice(keep)) {
    rmSync(dir.full, { recursive: true, force: true });
    removed.push(dir.name);
  }
  return removed;
}

export function createSnapshot(projectPath: string, backupRoot: string, options: SnapshotOptions = {}): EcoSnapshot {
  const createdAt = new Date().toISOString();
  const stem = basename(projectPath, ".eprj3");
  const stamp = createdAt.replace(/[:.]/g, "-");
  const backupDir = resolve(backupRoot, `${stem}-${stamp}`);
  const projectDir = resolve(dirname(projectPath));
  // 公共目录 / 多 .eprj3 / 超预算：在复制任何文件之前拒绝
  assertProjectScope(projectDir, options, "snapshot");
  mkdirSync(backupRoot, { recursive: true });
  // .eprj3 是「目录清单文件」，工程实体是它所在的目录；快照必须整目录复制，
  // 但用 filter 排除 .git/node_modules/data/tmp/dist 等明显非工程内容
  cpSync(projectDir, backupDir, { recursive: true, force: true, filter: snapshotCopyFilter(projectDir) });
  const pruned = pruneSnapshots(backupRoot, { keep: DEFAULT_SNAPSHOT_KEEP });
  return { backupDir, createdAt, files: countFiles(backupDir), pruned: pruned.length };
}

function countFiles(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) total += countFiles(full);
    else total += 1;
  }
  return total;
}

export async function takeScreenshot(
  client: LcedaClient,
  session: LcedaSession,
  outDir: string,
  fileName: string,
): Promise<string | null> {
  mkdirSync(outDir, { recursive: true });
  const dirUri = `${toCliPath(resolve(outDir))}/`;
  const code = buildScreenshotScript(fileName, dirUri);
  try {
    const result = await client.invoke<{ ok: boolean; path?: string; error?: string }>(session, code, {
      tag: `screenshot-${fileName}`,
      timeoutMs: 180_000,
    });
    if (!result || !result.ok || !result.path) return null;
    return handleExportedScreenshot(result.path, outDir, fileName);
  } catch {
    return null;
  }
}

/**
 * 多图页原理图调用 sch_ManufactureData.getPngFile 时返回的是 ZIP 压缩包而非单张 PNG
 * （官方 API 备注：包名可能为 schematic.zip，不能按请求 fileName 推断）。
 * 这里通过文件魔数识别 ZIP：把 ZIP 重命名保留，解压出全部图页图片到 <fileName>-pages/，
 * 并返回第一张 PNG 的路径供 report.html 内嵌，确保不出现「base64 嵌入 ZIP」的坏图。
 */
export function handleExportedScreenshot(exportedPath: string, outDir: string, fileName: string): string | null {
  const rawPath = resolve(exportedPath);
  if (!existsSync(rawPath)) return exportedPath;
  let buffer: Buffer;
  try {
    buffer = readFileSync(rawPath);
  } catch {
    return exportedPath;
  }
  if (!isZipBuffer(buffer)) return exportedPath;

  try {
    const entries = readZipEntries(buffer);
    const images = entries
      .filter((e) => /\.(png|svg|jpe?g)$/i.test(e.name))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (images.length === 0) return null;

    const pagesDir = join(outDir, `${fileName}-pages`);
    rmSync(pagesDir, { recursive: true, force: true });
    mkdirSync(pagesDir, { recursive: true });
    const saved: string[] = [];
    for (const entry of images) {
      const safe = basename(entry.name.replace(/\\/g, "/")).replace(/[^\w.\-]+/g, "_");
      if (!safe) continue;
      const target = join(pagesDir, safe);
      writeFileSync(target, entry.data);
      saved.push(target);
    }
    // 原始导出物保留为 .zip，避免目录里出现扩展名与内容不符的 .png
    const zipPath = join(outDir, `${fileName}-pages.zip`);
    try {
      renameSync(rawPath, zipPath);
    } catch {
      /* 保留原文件也不影响使用 */
    }
    return saved.find((p) => /\.png$/i.test(p)) ?? null;
  } catch {
    return null;
  }
}

export function patchScript(patch: EcoPatch): string {
  switch (patch.kind) {
    case "set-value":
    case "set-lcsc":
      return buildPropertyPatchScript(patch);
    case "add-cc-pulldown":
    case "add-i2c-pullup":
      return buildAddResistorPatchScript(patch);
    default:
      throw new Error(`未知补丁类型：${String(patch.kind)}`);
  }
}

export async function applyPatches(
  client: LcedaClient,
  session: LcedaSession,
  patches: readonly EcoPatch[],
  onProgress?: (message: string) => void,
): Promise<EcoPatchResult[]> {
  const results: EcoPatchResult[] = [];
  for (const patch of patches) {
    const label = `${patch.kind} ${patch.target}`;
    onProgress?.(`[eco] 执行 ${label}`);
    try {
      const raw = await client.invoke<{ ok: boolean; error?: unknown }>(session, patchScript(patch), {
        tag: `eco-${patch.kind}-${patch.target}`,
        timeoutMs: 240_000,
      });
      results.push({
        id: patch.id,
        kind: patch.kind,
        target: patch.target,
        ok: raw ? raw.ok === true : false,
        message: raw && raw.ok ? "已执行" : `失败：${JSON.stringify(raw && raw.error)}`,
        evidence: raw ? JSON.parse(JSON.stringify(raw)) : null,
      });
    } catch (error) {
      results.push({
        id: patch.id,
        kind: patch.kind,
        target: patch.target,
        ok: false,
        message: `异常：${(error as Error).message}`,
        evidence: null,
      });
    }
  }
  return results;
}

export interface ApplyOptions {
  backupRoot: string;
  workDir: string;
  onProgress?: (message: string) => void;
  /**
   * 修复后是否用官方 importChanges 自动同步原理图 → PCB（默认 true）。
   * 调用方可在修复前检测 PCB 是否已与原理图一致（存在 Netlist Error 则不一致），
   * 不一致时传 false 跳过同步，避免覆盖/破坏既有 PCB 布局后被大量布线类 DRC 淹没。
   */
  syncPcb?: boolean;
  /** 修复前的 ProjectIR：用于在快照/写入之前按护栏校验补丁目标位号与网络 */
  beforeIr: ProjectIR;
  /** 快照范围/预算选项（CLI、MCP 默认严格；allowWide 对应 --force-backup） */
  snapshot?: SnapshotOptions;
}

/** 标准闭环：备份目录 → 开 session → 改前截图 → 补丁 → 改后截图 → 关 session。 */
export async function applyEcoPlan(
  client: LcedaClient,
  plan: EcoPlan,
  options: ApplyOptions,
): Promise<EcoApplyResult> {
  // 护栏校验发生在快照与任何写入之前：不通过则整个计划拒绝执行
  assertSafeEcoPlan(plan, options.beforeIr);
  const snapshot = createSnapshot(plan.projectPath, options.backupRoot, options.snapshot ?? {});
  options.onProgress?.(
    `[eco] 已备份到 ${snapshot.backupDir}（${String(snapshot.files)} 个文件${snapshot.pruned ? `，清理旧备份 ${String(snapshot.pruned)} 份` : ""}）`,
  );

  const session = await client.open(plan.projectPath, { headless: true });
  const stem = basename(plan.projectPath, ".eprj3");
  const shotDir = resolve(options.workDir, "eco", stem);
  try {
    const screenshotBefore = await takeScreenshot(client, session, shotDir, "before");
    if (screenshotBefore) options.onProgress?.(`[eco] 改前截图：${screenshotBefore}`);
    const results = await applyPatches(client, session, plan.patches, options.onProgress);
    const screenshotAfter = await takeScreenshot(client, session, shotDir, "after");
    if (screenshotAfter) options.onProgress?.(`[eco] 改后截图：${screenshotAfter}`);
    const pcbSync =
      options.syncPcb === false
        ? {
            attempted: false,
            ok: false,
            message: "PCB 与原理图原本不一致（Netlist Error），已跳过自动同步，待手动更新 PCB",
            evidence: null,
          }
        : await syncPcb(client, session, results, options.onProgress);
    return { snapshot, screenshotBefore, screenshotAfter, results, pcbSync };
  } finally {
    await client.close(session);
  }
}

/** 把原理图变更同步到 PCB；失败不抛错，交由报告降级标注。 */
async function syncPcb(
  client: LcedaClient,
  session: LcedaSession,
  results: EcoPatchResult[],
  onProgress?: (message: string) => void,
): Promise<EcoPcbSyncResult> {
  const expected: string[] = [];
  for (const r of results) {
    if (!r.ok) continue;
    const designator = (r.evidence as { designator?: unknown } | null)?.designator;
    if (typeof designator === "string" && !expected.includes(designator)) expected.push(designator);
  }
  if (!results.some((r) => r.ok)) {
    return { attempted: false, ok: false, message: "没有成功执行的补丁，未同步 PCB", evidence: null };
  }
  onProgress?.("[eco] 同步原理图变更到 PCB（pcb_Document.importChanges force）");
  try {
    const raw = await client.invoke<Record<string, unknown>>(session, buildPcbSyncScript(expected), {
      tag: "eco-pcb-sync",
      timeoutMs: 240_000,
    });
    const ok = Boolean(raw && raw.ok === true);
    const message = ok
      ? `已同步到 PCB（器件 ${String(raw.pcbComponents ?? "?")} 个）`
      : `同步失败：${String((raw && (raw.error ?? raw.message)) ?? "未知原因")}`;
    return { attempted: true, ok, message, evidence: raw ? JSON.parse(JSON.stringify(raw)) : null };
  } catch (error) {
    return { attempted: true, ok: false, message: `同步异常：${(error as Error).message}`, evidence: null };
  }
}

export { existsSync };
