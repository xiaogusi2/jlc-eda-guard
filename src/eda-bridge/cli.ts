/**
 * 底层 CLI 调用层：整个项目（审图、DRC、BOM、ECO、报表）共用的唯一通道。
 *
 * 设计约束（均来自本机 v4.1.128 的真实 --help / doc 输出，勿凭记忆修改）：
 * - 每条命令返回同一 JSON envelope：{ ok, value } 或 { ok, error: { code, message } }
 * - `invoke` 的顶层 ok:true 只代表 JS 跑完了，业务结果必须看 value
 * - 路径一律用正斜杠；Windows 下不要经过 PowerShell，直接 spawn 并读管道
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import { TextDecoder } from "node:util";

export interface CliEnvelopeSuccess<T> {
  ok: true;
  value: T;
  logs?: unknown[];
  durationMs?: number;
}

export interface CliEnvelopeFailure {
  ok: false;
  error: { code: string; message: string; cause?: unknown };
}

export type CliEnvelope<T> = CliEnvelopeSuccess<T> | CliEnvelopeFailure;

export interface CliRunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export class CliError extends Error {
  readonly code: string;
  readonly details: unknown;

  constructor(message: string, code = "CLI_ERROR", details?: unknown) {
    super(message);
    this.name = "CliError";
    this.code = code;
    this.details = details;
  }
}

const MAX_STDOUT_BYTES = 32 * 1024 * 1024;
const MAX_STDERR_BYTES = 4 * 1024 * 1024;

export type CliPathSource = "env" | "config" | "registry" | "commonInstall";

export interface CliPathDetection {
  path: string;
  source: CliPathSource;
}

const CLI_EXE_NAMES = ["lceda-pro.exe", "easyeda-pro.exe"];
const WINDOWS_INSTALL_DIR_NAMES = ["lceda-pro", "easyeda-pro", "JLCEDA Pro", "EasyEDA Pro", "嘉立创EDA专业版"];
/** 本进程内缓存自动探测结果，避免 ensureCliPath 与 LcedaClient 构造重复扫描注册表/磁盘。 */
let cachedAutoDetection: CliPathDetection | null = null;

/** CLI 路径必须是实际存在的文件（目录、缺失路径都视为无效）。 */
function isExistingFile(value: string): boolean {
  try {
    return statSync(value).isFile();
  } catch {
    return false;
  }
}

/** 用户级配置路径：记住用户手动选择过的 lceda-pro.exe（跨仓库、跨终端生效）。 */
export function getCliConfigPath(): string {
  const override = process.env["JLC_EDA_GUARD_CONFIG"]?.trim();
  if (override) return override;
  if (process.platform === "win32") {
    const base = process.env["APPDATA"]?.trim() || join(homedir(), "AppData", "Roaming");
    return join(base, "jlc-eda-guard", "config.json");
  }
  const base = process.env["XDG_CONFIG_HOME"]?.trim() || join(homedir(), ".config");
  return join(base, "jlc-eda-guard", "config.json");
}

export function readStoredCliPath(): string | null {
  try {
    const parsed = JSON.parse(readFileSync(getCliConfigPath(), "utf8")) as { lcedaCli?: unknown };
    const value = typeof parsed.lcedaCli === "string" ? parsed.lcedaCli.trim() : "";
    return value && isExistingFile(value) ? value : null;
  } catch {
    return null;
  }
}

export function saveStoredCliPath(cliPath: string): string {
  const absolute = resolvePath(cliPath);
  const configPath = getCliConfigPath();
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, `${JSON.stringify({ lcedaCli: absolute, updatedAt: new Date().toISOString() }, null, 2)}\n`, "utf8");
  return configPath;
}

function cleanRegistryPath(raw: string): string {
  return raw
    .trim()
    .replace(/^"|"$/g, "")
    .replace(/,\s*-?\d+$/, "")
    .trim();
}

/**
 * 从 `reg query ... /s` 文本里提取可能的 lceda-pro.exe 路径。
 * 兼容 DisplayIcon（"C:\\...\\lceda-pro.exe",0）、InstallLocation 目录、App Paths 默认值。
 * 只做纯文本解析（不做存在性判断），方便单元测试。
 */
export function parseRegistryCliCandidates(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (candidate: string): void => {
    const cleaned = cleanRegistryPath(candidate);
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(cleaned);
    }
  };
  const blocks = text.split(/\r?\n\s*\r?\n/);
  for (const block of blocks) {
    if (!/lceda|easyeda|jlc|嘉立创/i.test(block)) continue;
    const direct = block.match(/[A-Za-z]:[\\/][^\r\n"'<>|]*(?:lceda-pro|easyeda-pro)\.exe/i);
    if (direct) add(direct[0]);
    for (const field of ["InstallLocation", "DisplayIcon"]) {
      const match = block.match(new RegExp(`^\\s*${field}\\s+REG_\\w+\\s+(.+?)\\s*$`, "im"));
      if (!match) continue;
      const value = cleanRegistryPath(match[1] ?? "");
      if (!value) continue;
      if (/\.exe$/i.test(value)) {
        if (/(?:lceda-pro|easyeda-pro)\.exe$/i.test(value)) add(value);
      } else {
        for (const exe of CLI_EXE_NAMES) add(join(value, exe));
      }
    }
  }
  return out;
}

function queryWindowsRegistry(): string {
  const keys = [
    "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\lceda-pro.exe",
    "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\easyeda-pro.exe",
    "HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\lceda-pro.exe",
    "HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\easyeda-pro.exe",
  ];
  const parts: string[] = [];
  for (const key of keys) {
    try {
      const result = spawnSync("reg.exe", ["query", key, "/s"], {
        windowsHide: true,
        timeout: 8000,
        maxBuffer: 16 * 1024 * 1024,
        encoding: "buffer",
      });
      const buffer = result.stdout;
      if (!buffer || result.status !== 0) continue;
      const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(String(buffer), "utf8");
      parts.push(bytes.toString("utf8"));
      try {
        parts.push(new TextDecoder("gbk").decode(bytes));
      } catch {
        // 运行环境没有 GBK 解码器时，仅用 UTF-8 结果。
      }
    } catch {
      // 注册表查询失败不影响后续常见目录 / PATH 探测。
    }
  }
  return parts.join("\n\n");
}

/**
 * 常见安装目录 + PATH 候选（按存在性由调用方过滤）。
 * 覆盖 Program Files (x86)、LocalAppData\Programs、各盘根目录与 CloudDownloads/Apps/Tools/Programs 等子目录。
 */
export function commonCliCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (candidate: string): void => {
    const key = candidate.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(candidate);
    }
  };

  if (process.platform === "win32") {
    const directories: string[] = [];
    for (const raw of [env["ProgramFiles"], env["ProgramFiles(x86)"], env["LOCALAPPDATA"], env["APPDATA"], env["USERPROFILE"]]) {
      const dir = raw?.trim();
      if (dir) directories.push(dir, join(dir, "Programs"));
    }
    for (const base of directories) {
      for (const name of WINDOWS_INSTALL_DIR_NAMES) {
        for (const exe of CLI_EXE_NAMES) add(join(base, name, exe));
      }
    }
    for (const letter of "CDEFGHIJKLMNOPQRSTUVWXYZ") {
      const drive = `${letter}:\\`;
      if (!existsSync(drive)) continue;
      for (const name of WINDOWS_INSTALL_DIR_NAMES) {
        for (const exe of CLI_EXE_NAMES) add(join(drive, name, exe));
      }
      for (const sub of ["CloudDownloads", "Downloads", "Apps", "Tools", "Programs"]) {
        for (const name of WINDOWS_INSTALL_DIR_NAMES) {
          for (const exe of CLI_EXE_NAMES) add(join(drive, sub, name, exe));
        }
      }
      try {
        for (const entry of readdirSync(drive, { withFileTypes: true })) {
          if (!entry.isDirectory() || !/lceda|easyeda|嘉立创/i.test(entry.name)) continue;
          for (const exe of CLI_EXE_NAMES) add(join(drive, entry.name, exe));
        }
      } catch {
        // 某些盘符不可枚举时忽略。
      }
    }
  } else {
    for (const candidate of [
      "/Applications/lceda-pro.app/Contents/MacOS/lceda-pro",
      "/Applications/easyeda-pro.app/Contents/MacOS/easyeda-pro",
    ]) {
      add(candidate);
    }
  }

  const pathValue = env["PATH"] ?? env["Path"] ?? "";
  const delimiter = process.platform === "win32" ? ";" : ":";
  for (const rawDir of pathValue.split(delimiter)) {
    const dir = rawDir.trim().replace(/^"|"$/g, "");
    if (!dir) continue;
    for (const exe of CLI_EXE_NAMES) add(join(dir, exe));
    add(join(dir, process.platform === "win32" ? "lceda-pro.exe" : "lceda-pro"));
  }
  return out;
}

/**
 * 自动探测顺序：LCEDA_CLI 环境变量 → 用户保存的选择 → Windows 注册表 → 常见安装目录 / PATH。
 * 若 LCEDA_CLI 已显式设置但路径无效，直接报错说明原因，不回退到其他候选。
 */
export function detectCliPath(): CliPathDetection | null {
  const fromEnv = process.env["LCEDA_CLI"]?.trim();
  if (fromEnv) {
    if (isExistingFile(fromEnv)) return { path: fromEnv, source: "env" };
    throw new CliError(
      `LCEDA_CLI 已设置为 "${fromEnv}"，但该路径不存在或不可执行。请修正环境变量 LCEDA_CLI 后再试（不会回退到其他安装路径）。`,
      "CLI_PATH_INVALID",
      { LCEDA_CLI: fromEnv },
    );
  }

  const stored = readStoredCliPath();
  if (stored) return { path: stored, source: "config" };
  if (cachedAutoDetection && isExistingFile(cachedAutoDetection.path)) return cachedAutoDetection;

  if (process.platform === "win32") {
    const registryText = queryWindowsRegistry();
    if (registryText) {
      for (const candidate of parseRegistryCliCandidates(registryText)) {
        if (isExistingFile(candidate)) {
          cachedAutoDetection = { path: candidate, source: "registry" };
          return cachedAutoDetection;
        }
      }
    }
  }
  for (const candidate of commonCliCandidates()) {
    if (isExistingFile(candidate)) {
      cachedAutoDetection = { path: candidate, source: "commonInstall" };
      return cachedAutoDetection;
    }
  }
  return null;
}

export function resolveCliPath(): string {
  const detected = detectCliPath();
  if (detected) return detected.path;
  // 交给系统 PATH 解析；后续 spawn 会以 ENOENT 失败并给出明确错误
  return process.platform === "win32" ? "lceda-pro.exe" : "lceda-pro";
}

/**
 * CLI 入口使用：自动探测；找不到时在交互终端里让用户输入一次路径并记住。
 * 非交互环境（管道 / CI / MCP）会抛 CLI_NOT_FOUND，提示用 LCEDA_CLI 或交互终端配置。
 */
export async function ensureCliPath(): Promise<string> {
  const detected = detectCliPath();
  if (detected) return detected.path;

  if (process.stdin.isTTY && process.stdout.isTTY) {
    const { createInterface } = await import("node:readline/promises");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const raw = await rl.question("未自动找到嘉立创 EDA 专业版（lceda-pro.exe）。请输入它的完整路径（留空跳过）：");
        const answer = raw.trim().replace(/^["']|["']$/g, "");
        if (!answer) break;
        if (isExistingFile(answer)) {
          const absolute = resolvePath(answer);
          const configPath = saveStoredCliPath(absolute);
          process.stdout.write(`已记住 CLI 路径：${absolute}\n配置文件：${configPath}\n`);
          return absolute;
        }
        process.stdout.write(`路径不存在：${answer}\n`);
      }
    } finally {
      rl.close();
    }
  }
  throw new CliError(
    `未找到 lceda-pro.exe。已自动检查 Windows 注册表卸载项 / App Paths、常见安装目录与 PATH。` +
      `请设置环境变量 LCEDA_CLI，或在交互终端重新运行并按提示输入路径（会记住到 ${getCliConfigPath()}）。`,
    "CLI_NOT_FOUND",
  );
}

export async function runCli(cliPath: string, args: readonly string[], timeoutMs = 60_000): Promise<CliRunResult> {
  return await new Promise<CliRunResult>((resolve, reject) => {
    const child = spawn(cliPath, [...args], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;

    const fail = (error: CliError): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      reject(error);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);

    const stdoutStream = child.stdout;
    const stderrStream = child.stderr;
    if (!stdoutStream || !stderrStream) {
      clearTimeout(timer);
      reject(new CliError("CLI 子进程未提供 stdout/stderr 管道", "SPAWN_FAILED", { args }));
      return;
    }
    stdoutStream.setEncoding("utf8");
    stderrStream.setEncoding("utf8");
    stdoutStream.on("data", (chunk: string) => {
      stdoutBytes += Buffer.byteLength(chunk, "utf8");
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        fail(
          new CliError(
            `CLI stdout 超过 ${String(MAX_STDOUT_BYTES / 1024 / 1024)}MB 上限，已终止进程以防内存耗尽：${args.join(" ")}`,
            "STDOUT_LIMIT",
            { args },
          ),
        );
        return;
      }
      stdout += chunk;
    });
    stderrStream.on("data", (chunk: string) => {
      stderrBytes += Buffer.byteLength(chunk, "utf8");
      if (stderrBytes > MAX_STDERR_BYTES) {
        stderr += "\n...（stderr 超过上限，已截断）";
        return;
      }
      stderr += chunk;
    });
    child.on("error", (error) => {
      fail(new CliError(`无法启动 CLI：${cliPath}（${error.message}）`, "SPAWN_FAILED", { args }));
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

/**
 * 从可能带有前导空行 / 日志的输出里截出 JSON envelope：
 *  1) 整段文本就是 JSON；
 *  2) 最后一行（常见 CLI 输出把 envelope 放在最后一行；必须含布尔 ok，避免把末尾日志 JSON 误当结果）；
 *  3) 花括号平衡扫描（跳过字符串与转义），优先返回含 ok 字段的完整对象。
 */
export function extractJsonObject(text: string): string | null {
  const cleaned = text.replace(/^\uFEFF/, "").trim();
  if (!cleaned) return null;

  const tryParse = (candidate: string): Record<string, unknown> | null => {
    try {
      const value: unknown = JSON.parse(candidate);
      return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };

  const whole = tryParse(cleaned);
  if (whole) return JSON.stringify(whole);

  const lines = cleaned.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const parsed = tryParse(lines[i] as string);
    if (parsed && typeof parsed.ok === "boolean") return JSON.stringify(parsed);
  }

  let fallback: string | null = null;
  for (let start = cleaned.indexOf("{"); start >= 0; start = cleaned.indexOf("{", start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < cleaned.length; i += 1) {
      const ch = cleaned[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          const candidate = cleaned.slice(start, i + 1);
          const parsed = tryParse(candidate);
          if (parsed) {
            if ("ok" in parsed) return candidate;
            fallback ??= candidate;
          }
          break;
        }
      }
    }
  }
  return fallback;
}

export async function callCli<T>(cliPath: string, args: readonly string[], timeoutMs = 60_000): Promise<T> {
  const result = await runCli(cliPath, args, timeoutMs);
  if (result.timedOut) {
    throw new CliError(`CLI 超时（${timeoutMs}ms）：${args.join(" ")}`, "TIMEOUT", result);
  }
  const json = extractJsonObject(result.stdout);
  if (json === null) {
    const preview = result.stdout.slice(0, 500);
    throw new CliError(
      `CLI 没有返回 JSON（退出码 ${String(result.code)}）：${args.join(" ")}\nstdout 前 500 字符：${preview || "（空）"}\nstderr 前 500 字符：${result.stderr.slice(0, 500) || "（空）"}`,
      "NO_JSON",
      result,
    );
  }

  let envelope: CliEnvelope<T>;
  try {
    envelope = JSON.parse(json) as CliEnvelope<T>;
  } catch (error) {
    throw new CliError(`CLI 返回的 JSON 无法解析：${(error as Error).message}`, "BAD_JSON", { json });
  }

  if (!envelope.ok) {
    const err = (envelope as CliEnvelopeFailure).error;
    throw new CliError(`${err.code}: ${err.message}`, err.code, err.cause);
  }
  return envelope.value;
}

export interface OpenResult {
  sessionId: string;
  renderId: number;
  path: string;
  headless: boolean;
}

export interface DoctorResult {
  endpoint: string;
  connected: boolean;
  bridgeVersion: string | null;
  versionMatch: boolean | null;
}

/**
 * 在编辑器命令空间里执行一段 JS（async 函数体）。
 * 源码走 --code-file，绕开 Windows 命令行长度限制；返回值即 JS 的 return。
 */
export async function invokeEditor<T>(
  cliPath: string,
  sessionId: string,
  codeFile: string,
  options: { timeoutMs?: number; args?: Record<string, unknown> } = {},
): Promise<T> {
  const argv = ["invoke", "--session", sessionId, "--code-file", codeFile, "--timeout", String(options.timeoutMs ?? 120_000)];
  if (options.args) argv.push("--args", JSON.stringify(options.args));
  return await callCli<T>(cliPath, argv, (options.timeoutMs ?? 120_000) + 30_000);
}
