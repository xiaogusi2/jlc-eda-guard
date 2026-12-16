/**
 * LcedaClient：全项目唯一的编辑器会话封装。
 *
 * 实测（v4.1.128）得到的生命周期：
 *   open --path <x.eprj3> --headless true  -> { sessionId }
 *   invoke --session <id> --code-file <js> -> { value }（脚本里的 return）
 *   session close --session <id> --destroy
 *
 * 约束：
 * - 只关闭自己 open 出来的 session；绝不触碰 origin:user 的会话
 * - 工程文件在 open 返回后仍在异步加载，脚本内部必须轮询 waitForReady
 * - 坐标/单位换算只在 IR 层做，这一层保持原样透传
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { callCli, invokeEditor, resolveCliPath, type OpenResult } from "./cli.js";
import { assertOwnedSession } from "../core/constraints.js";

export interface LcedaSession {
  readonly sessionId: string;
  readonly projectPath: string;
  readonly cliPath: string;
}

export interface LcedaClientOptions {
  /** 默认取 LCEDA_CLI 环境变量，其次本机实测路径 */
  cliPath?: string;
  /** 会话内 invoke 默认超时（毫秒） */
  invokeTimeoutMs?: number;
  /** 生成脚本与中间产物的目录，默认 <cwd>/data/tmp */
  workDir?: string;
}

export class LcedaClient {
  readonly cliPath: string;
  readonly workDir: string;
  private readonly invokeTimeoutMs: number;
  /** 本进程通过 open 创建并登记的 session；close 只接受这里登记的 id */
  private readonly ownedSessions = new Set<string>();

  constructor(options: LcedaClientOptions = {}) {
    this.cliPath = options.cliPath ?? resolveCliPath();
    this.workDir = resolve(options.workDir ?? join(process.cwd(), "data", "tmp"));
    this.invokeTimeoutMs = options.invokeTimeoutMs ?? 180_000;
    mkdirSync(this.workDir, { recursive: true });
  }

  /** 打开工程并拿到会话；headless 默认 true，不弹 UI。 */
  async open(projectPath: string, options: { headless?: boolean; timeoutMs?: number } = {}): Promise<LcedaSession> {
    const headless = options.headless ?? true;
    const value = await callCli<OpenResult>(
      this.cliPath,
      ["open", "--path", toCliPath(projectPath), "--headless", String(headless)],
      options.timeoutMs ?? 120_000,
    );
    if (!value.sessionId) {
      throw new Error(`open 未返回 sessionId：${projectPath}`);
    }
    this.ownedSessions.add(value.sessionId);
    return { sessionId: value.sessionId, projectPath, cliPath: this.cliPath };
  }

  /**
   * 在会话里执行一段 async 函数体（必须 `return` 一个 JSON 可序列化值）。
   * 源码写文件再 `--code-file` 传入，避免 Windows 命令行长度限制。
   */
  async invoke<T>(session: LcedaSession, code: string, options: { timeoutMs?: number; tag?: string } = {}): Promise<T> {
    const tag = (options.tag ?? "invoke").replace(/[^A-Za-z0-9_-]/g, "_");
    const codeFile = join(this.workDir, `code-${tag}-${Date.now()}.js`);
    writeFileSync(codeFile, code, "utf8");
    const timeoutMs = options.timeoutMs ?? this.invokeTimeoutMs;
    return await invokeEditor<T>(this.cliPath, session.sessionId, toCliPath(codeFile), { timeoutMs });
  }

  /** 关闭并销毁会话；失败只告警，不掩盖主流程错误。 */
  async close(session: LcedaSession): Promise<void> {
    // 护栏：绝不触碰 origin:user 会话或任何不是本进程创建/登记的会话
    assertOwnedSession(session.sessionId, this.ownedSessions);
    try {
      await callCli<{ sessionId: string; status: string }>(
        this.cliPath,
        ["session", "close", "--session", session.sessionId, "--destroy"],
        30_000,
      );
    } catch {
      // 会话可能已被编辑器进程退出回收，这里不抛
    } finally {
      this.ownedSessions.delete(session.sessionId);
    }
  }

  /** 标准生命周期：open -> fn -> finally close。任何异常都不会泄漏会话。 */
  async withSession<T>(
    projectPath: string,
    fn: (session: LcedaSession) => Promise<T>,
    options: { headless?: boolean; timeoutMs?: number } = {},
  ): Promise<T> {
    const session = await this.open(projectPath, options);
    try {
      return await fn(session);
    } finally {
      await this.close(session);
    }
  }
}

/** CLI 只认正斜杠路径；Windows 反斜杠在部分参数里会被吞。 */
export function toCliPath(path: string): string {
  return path.replace(/\\/g, "/");
}
