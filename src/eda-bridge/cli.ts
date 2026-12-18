/**
 * 底层 CLI 调用层：整个项目（审图、DRC、BOM、ECO、报表）共用的唯一通道。
 *
 * 设计约束（均来自本机 v4.1.128 的真实 --help / doc 输出，勿凭记忆修改）：
 * - 每条命令返回同一 JSON envelope：{ ok, value } 或 { ok, error: { code, message } }
 * - `invoke` 的顶层 ok:true 只代表 JS 跑完了，业务结果必须看 value
 * - 路径一律用正斜杠；Windows 下不要经过 PowerShell，直接 spawn 并读管道
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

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

/**
 * 依次尝试：LCEDA_CLI 环境变量 → 已知安装位置 → PATH 中的 lceda-pro / easyeda-pro。
 * 若 LCEDA_CLI 已显式设置但路径无效，直接报错说明原因，不回退到其他候选。
 */
export function resolveCliPath(): string {
  const fromEnv = process.env["LCEDA_CLI"]?.trim();
  if (fromEnv) {
    if (existsSync(fromEnv)) return fromEnv;
    throw new CliError(
      `LCEDA_CLI 已设置为 "${fromEnv}"，但该路径不存在或不可执行。请修正环境变量 LCEDA_CLI 后再试（不会回退到其他安装路径）。`,
      "CLI_PATH_INVALID",
      { LCEDA_CLI: fromEnv },
    );
  }

  const candidates = [
    "C:/Program Files/lceda-pro/lceda-pro.exe",
    "C:/Program Files (x86)/lceda-pro/lceda-pro.exe",
    "C:/Program Files/easyeda-pro/easyeda-pro.exe",
    "C:/Program Files (x86)/easyeda-pro/easyeda-pro.exe",
    "/Applications/lceda-pro.app/Contents/MacOS/lceda-pro",
    "/Applications/easyeda-pro.app/Contents/MacOS/easyeda-pro",
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }

  // 交给系统 PATH 解析；后续 spawn 会以 ENOENT 失败并给出明确错误
  return process.platform === "win32" ? "lceda-pro.exe" : "lceda-pro";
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
