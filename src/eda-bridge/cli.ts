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

/**
 * 依次尝试：LCEDA_CLI 环境变量 → 已知安装位置 → PATH 中的 lceda-pro / easyeda-pro。
 * 返回第一个真实存在的可执行文件；全部落空则抛错（不要瞎猜路径）。
 */
export function resolveCliPath(): string {
  const fromEnv = process.env["LCEDA_CLI"];
  if (fromEnv && existsSync(fromEnv)) return fromEnv;

  const candidates = [
    "E:/CloudDownloads/lceda-pro/lceda-pro.exe",
    "C:/Program Files/lceda-pro/lceda-pro.exe",
    "C:/Program Files/easyeda-pro/easyeda-pro.exe",
    "D:/lceda-pro/lceda-pro.exe",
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
      stdout += chunk;
    });
    stderrStream.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new CliError(`无法启动 CLI：${cliPath}（${error.message}）`, "SPAWN_FAILED", { args }));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

/** 从可能带有前导空行 / 日志的输出里截出第一个完整 JSON 对象。 */
export function extractJsonObject(text: string): string | null {
  const cleaned = text.replace(/^\uFEFF/, "");
  const start = cleaned.indexOf("{");
  if (start < 0) return null;
  const end = cleaned.lastIndexOf("}");
  if (end <= start) return null;
  return cleaned.slice(start, end + 1);
}

export async function callCli<T>(cliPath: string, args: readonly string[], timeoutMs = 60_000): Promise<T> {
  const result = await runCli(cliPath, args, timeoutMs);
  if (result.timedOut) {
    throw new CliError(`CLI 超时（${timeoutMs}ms）：${args.join(" ")}`, "TIMEOUT", result);
  }
  const json = extractJsonObject(result.stdout);
  if (json === null) {
    throw new CliError(`CLI 没有返回 JSON（退出码 ${String(result.code)}）：${args.join(" ")}`, "NO_JSON", result);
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
