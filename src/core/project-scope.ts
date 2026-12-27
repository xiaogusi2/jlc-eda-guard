/**
 * 工程目录范围检查（快照备份 + 缓存指纹共用）。
 *
 * 目标：绝不对盘符根目录、用户主目录、桌面 / 文档等公共目录做大范围复制或哈希；
 * 目录内文件数 / 字节数超过预算、存在多个 .eprj3 时默认拒绝（除非显式 allowWide）。
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync, type Dirent } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, parse, resolve } from "node:path";

export const DEFAULT_MAX_FILES = 2000;
export const DEFAULT_MAX_BYTES = 500 * 1024 * 1024;
/** 快照目录标记文件名与格式（只清理带标记的目录，且按工程分组保留） */
export const SNAPSHOT_MARKER = ".jlc-eda-guard-snapshot";

/** 明显不是 EDA 工程内容的目录/文件，备份与指纹遍历时排除。 */
export const SNAPSHOT_EXCLUDED_NAMES: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  "data",
  "tmp",
  "dist",
  ".vscode",
  ".idea",
  "__pycache__",
  ".pytest_cache",
]);

export interface SnapshotOptions {
  /** 允许对超出预算/多个 .eprj3 的目录做备份（CLI --force-backup；公共目录仍拒绝） */
  allowWide?: boolean;
  maxFiles?: number;
  maxBytes?: number;
}

export interface ScannedFile {
  /** 相对工程目录的 posix 路径 */
  rel: string;
  size: number;
  mtimeMs: number;
}

export interface ProjectScan {
  files: ScannedFile[];
  totalBytes: number;
  eprj3Files: string[];
  /** 超过预算时提前停止，并标记原因 */
  exceeded: "files" | "bytes" | null;
}

function normalizeForCompare(path: string): string {
  const abs = resolve(path);
  return process.platform === "win32" ? abs.toLowerCase() : abs;
}

/** 盘符根目录、用户主目录、桌面、文档、下载、OneDrive 等公共目录。 */
export function isPublicDirectory(dir: string): boolean {
  const target = normalizeForCompare(dir);
  // 目标目录自身所在盘符的根（Windows 下 D:\、E:\ 等非系统盘同样拒绝）。
  if (target === normalizeForCompare(parse(resolve(dir)).root)) return true;
  const home = resolve(homedir());
  const root = parse(home).root;
  const candidates: string[] = [
    root,
    home,
    join(home, "Desktop"),
    join(home, "Documents"),
    join(home, "Downloads"),
    join(home, "OneDrive"),
    join(home, "OneDrive", "Desktop"),
    join(home, "OneDrive", "Documents"),
    join(home, "Public"),
    join(home, "桌面"),
    join(home, "文档"),
    join(root, "Users", "Public"),
    join(root, "Users", "Public", "Desktop"),
    join(root, "Users", "Public", "Documents"),
  ];
  return candidates.some((candidate) => normalizeForCompare(candidate) === target);
}

export interface ScanOptions {
  maxFiles?: number;
  maxBytes?: number;
  excludeNames?: ReadonlySet<string>;
}

/** 遍历工程目录（不跟随符号链接、排除明显非工程目录），超预算时提前停止。 */
export function scanProjectDirectory(dir: string, options: ScanOptions = {}): ProjectScan {
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const exclude = options.excludeNames ?? SNAPSHOT_EXCLUDED_NAMES;
  const files: ScannedFile[] = [];
  const eprj3Files: string[] = [];
  let totalBytes = 0;
  let exceeded: "files" | "bytes" | null = null;
  const root = resolve(dir);

  const walk = (current: string, prefix: string): void => {
    if (exceeded) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (exceeded) return;
      if (entry.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (exclude.has(entry.name)) continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full, rel);
        continue;
      }
      if (!entry.isFile()) continue;
      let size = 0;
      let mtimeMs = 0;
      try {
        const stat = statSync(full);
        size = stat.size;
        mtimeMs = stat.mtimeMs;
      } catch {
        continue;
      }
      files.push({ rel, size, mtimeMs });
      totalBytes += size;
      if (entry.name.toLowerCase().endsWith(".eprj3")) eprj3Files.push(rel);
      if (files.length > maxFiles) exceeded = "files";
      else if (totalBytes > maxBytes) exceeded = "bytes";
    }
  };
  walk(root, "");
  return { files, totalBytes, eprj3Files, exceeded };
}

const ERROR_MOVE_PROJECT = "工程位于公共目录（盘符根目录 / 用户主目录 / 桌面 / 文档等），请把工程放在独立文件夹内后再执行。";

/**
 * 备份/缓存遍历前的范围校验。公共目录永远拒绝；预算与多个 .eprj3 可通过 allowWide 放行。
 */
export function assertProjectScope(projectDir: string, options: SnapshotOptions = {}, purpose: "snapshot" | "cache" = "snapshot"): ProjectScan {
  const absDir = resolve(projectDir);
  if (isPublicDirectory(absDir)) throw new Error(ERROR_MOVE_PROJECT);
  const scan = scanProjectDirectory(absDir, {
    ...(options.maxFiles !== undefined ? { maxFiles: options.maxFiles } : {}),
    ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
  });
  if (options.allowWide) return scan;
  const what = purpose === "snapshot" ? "备份" : "建缓存";
  const hint = purpose === "snapshot" ? "或确认后使用 --force-backup 手动确认" : "确认后使用 --force-backup，或用 --no-cache 跳过缓存";
  if (scan.eprj3Files.length > 1) {
    throw new Error(
      `工程目录内发现 ${String(scan.eprj3Files.length)} 个 .eprj3 文件（${scan.eprj3Files.join("、")}），拒绝自动${what}；请将工程放入独立目录，${hint}。`,
    );
  }
  if (scan.exceeded === "files") {
    throw new Error(
      `工程目录文件数超过自动${what}预算（>${String(options.maxFiles ?? DEFAULT_MAX_FILES)} 个），请确认目录内容，${hint}。`,
    );
  }
  if (scan.exceeded === "bytes") {
    const mb = ((options.maxBytes ?? DEFAULT_MAX_BYTES) / 1024 / 1024).toFixed(0);
    throw new Error(
      `工程目录大小超过自动${what}预算（>${mb}MB），请确认目录内容，${hint}。`,
    );
  }
  return scan;
}

/** 工程目录扫描供 cpSync filter 复用：排除指定名字的目录/文件，但始终保留工程根目录本身。 */
export function snapshotCopyFilter(projectDir: string): (src: string) => boolean {
  const root = resolve(projectDir);
  return (src: string): boolean => {
    if (normalizeForCompare(src) === normalizeForCompare(root)) return true;
    return !SNAPSHOT_EXCLUDED_NAMES.has(basename(src));
  };
}

/**
 * 工程指纹：相对路径 + 大小 + mtimeMs 排序后 sha256 前 16 位。
 * 目录遍历复用 1.1 的范围限制（公共目录 / 多 .eprj3 / 超预算都会抛错，由调用方降级为不缓存）。
 */
export function projectFingerprint(projectPath: string, options: SnapshotOptions = {}): string {
  const absProject = resolve(projectPath);
  const dir = dirname(absProject);
  if (!existsSync(dir)) throw new Error(`工程目录不存在：${dir}`);
  const scan = assertProjectScope(dir, options, "cache");
  const entries = scan.files
    .map((file) => [file.rel, file.size, String(Math.round(file.mtimeMs))] as const)
    .sort((a, b) => a[0].localeCompare(b[0]));
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex").slice(0, 16);
}
