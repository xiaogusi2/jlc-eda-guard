/**
 * 极简 MCP 服务（stdio，按行 JSON-RPC，无第三方依赖）。
 *   node/tsx src/mcp/server.ts
 * 暴露工具（全部复用 src/core、src/rules、src/bom、src/eco 同一套底层）：
 *   inspect_project / run_rules / audit_bom / plan_eco / apply_eco / explain_project
 */
import { createInterface } from "node:readline";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LcedaClient } from "../eda-bridge/client.js";
import { loadDotEnv } from "../agent/dotenv.js";
import { analyzeProject } from "../agent/explain.js";
import { inspectProject, isPcbConsistentWithSchematic, summarizeReport } from "../core/pipeline.js";
import { applyEcoPlan } from "../eco/apply.js";
import { buildEcoPlan } from "../eco/planner.js";
import { buildComparison } from "../report/compare.js";
import { renderHtmlReport } from "../report/html.js";
import { reportToMarkdown } from "../report/markdown.js";

function packageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8")) as { version?: unknown };
    return typeof pkg.version === "string" && pkg.version !== "" ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

const SERVER_INFO = { name: "jlc-eda-guard", version: packageVersion() };

/** 写入门禁：仅服务端显式开启（环境变量 JLC_EDA_ALLOW_APPLY=1 或启动参数 --allow-apply）才允许 apply_eco。 */
function applyWriteAllowed(): boolean {
  return process.env.JLC_EDA_ALLOW_APPLY === "1" || process.argv.includes("--allow-apply");
}

/** 宽范围备份是服务端开关，不接受客户端/模型参数自报（JLC_EDA_ALLOW_WIDE_BACKUP=1 或 --allow-wide-backup）。 */
function wideBackupAllowed(): boolean {
  return process.env.JLC_EDA_ALLOW_WIDE_BACKUP === "1" || process.argv.includes("--allow-wide-backup");
}

const TOOLS = [
  {
    name: "inspect_project",
    description: "对 .eprj3 工程做体检：提取 ProjectIR、跑 6 条确定性规则、BOM 审计，返回结论、计数与问题列表。",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: ".eprj3 工程的本地绝对/相对路径" },
        noCache: { type: "boolean", description: "忽略 data/tmp/ir-cache 缓存，强制重新提取" },
      },
      required: ["project"],
    },
  },
  {
    name: "run_rules",
    description: "只运行确定性排雷规则（Type-C CC / I2C 上拉 / UART 交叉 / 单端与缺值 / 去耦距离 / 官方 DRC 聚合），返回 findings。",
    inputSchema: {
      type: "object",
      properties: { project: { type: "string" }, noCache: { type: "boolean" } },
      required: ["project"],
    },
  },
  {
    name: "audit_bom",
    description: "审计 BOM：缺立创编号/参数值、扩展库物料、基础库平替建议与预计节省的 SMT 换料费。",
    inputSchema: {
      type: "object",
      properties: { project: { type: "string" }, noCache: { type: "boolean" } },
      required: ["project"],
    },
  },
  {
    name: "plan_eco",
    description: "只读生成 ECO 修改清单（dry-run），不修改工程：补参数值、写立创基础库编号、补 Type-C CC 下拉/I2C 上拉。",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        includeCircuitRepair: { type: "boolean", description: "是否包含新增器件类补丁（默认 true）" },
        autoValues: { type: "boolean", description: "缺参数值时是否自动写入推断值（默认 false，只给建议）" },
        noCache: { type: "boolean" },
      },
      required: ["project"],
    },
  },
  {
    name: "apply_eco",
    description:
      "执行 ECO 修复：自动备份目录 + 前后截图 + 补丁 + 复检 + 对比报告 + HTML。必须显式传 confirm=true，且服务端需开启 JLC_EDA_ALLOW_APPLY=1 或 --allow-apply；未开启时只能调用 plan_eco 预览。宽范围备份（多 .eprj3 / 超预算目录）仅能由服务端开关 JLC_EDA_ALLOW_WIDE_BACKUP=1 或 --allow-wide-backup 开启，客户端参数无法绕过。",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        confirm: { type: "boolean", description: "必须为 true 才会修改工程" },
        includeCircuitRepair: { type: "boolean" },
        autoValues: { type: "boolean", description: "缺参数值时是否自动写入推断值（默认 false，只给建议）" },
        noCache: { type: "boolean" },
      },
      required: ["project", "confirm"],
    },
  },
  {
    name: "explain_project",
    description: "确定性排障助手（不调用大模型）：根据中文问题描述返回根因、影响范围、修复建议与可自动修复性。",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        question: { type: "string", description: "中文问题描述，例如“为什么过不了？CC 下拉有问题吗？”" },
        noCache: { type: "boolean" },
      },
      required: ["project"],
    },
  },
];

interface ToolArgs {
  project?: unknown;
  noCache?: unknown;
  includeCircuitRepair?: unknown;
  confirm?: unknown;
  question?: unknown;
  autoValues?: unknown;
}

function getProject(args: ToolArgs): string {
  if (typeof args.project !== "string" || args.project.trim() === "") throw new Error("缺少参数 project（.eprj3 路径）");
  if (/^https?:\/\//i.test(args.project)) throw new Error("暂不支持在线工程标识/URL：请先下载为本地 .eprj3");
  const projectPath = resolve(args.project);
  if (!existsSync(projectPath)) throw new Error(`工程文件不存在：${projectPath}`);
  return projectPath;
}

function newClient(): LcedaClient {
  return new LcedaClient({ workDir: join(process.cwd(), "data", "tmp") });
}

function log(message: string): void {
  process.stderr.write(`${message}\n`);
}

async function callTool(name: string, rawArgs: unknown): Promise<unknown> {
  const args = (rawArgs ?? {}) as ToolArgs;
  const projectPath = getProject(args);
  const noCache = args.noCache === true;
  const includeCircuitRepair = args.includeCircuitRepair !== false;
  const client = newClient();

  if (name === "inspect_project") {
    const outcome = await inspectProject(client, projectPath, { noCache, onProgress: log, scope: { allowWide: wideBackupAllowed() } });
    return summarizeReport(outcome.report);
  }
  if (name === "run_rules") {
    const outcome = await inspectProject(client, projectPath, { noCache, onProgress: log, scope: { allowWide: wideBackupAllowed() } });
    return {
      project: outcome.report.project,
      counts: outcome.run.counts,
      byRule: outcome.run.byRule,
      findings: outcome.run.findings,
    };
  }
  if (name === "audit_bom") {
    const outcome = await inspectProject(client, projectPath, { noCache, onProgress: log, scope: { allowWide: wideBackupAllowed() } });
    return outcome.bom;
  }
  if (name === "plan_eco") {
    const outcome = await inspectProject(client, projectPath, { noCache, onProgress: log, scope: { allowWide: wideBackupAllowed() } });
    const plan = buildEcoPlan(outcome.ir, outcome.bom, outcome.run, {
      projectPath,
      includeCircuitRepair,
      autoValues: args.autoValues === true,
    });
    return { plan, dryRun: true };
  }
  if (name === "explain_project") {
    const outcome = await inspectProject(client, projectPath, { noCache, onProgress: log, scope: { allowWide: wideBackupAllowed() } });
    const plan = buildEcoPlan(outcome.ir, outcome.bom, outcome.run, {
      projectPath,
      includeCircuitRepair,
      autoValues: args.autoValues === true,
    });
    const input = { projectPath, run: outcome.run, bom: outcome.bom, plan };
    return analyzeProject(
      typeof args.question === "string" ? { ...input, question: args.question } : input,
    );
  }
  if (name === "apply_eco") {
    if (!applyWriteAllowed()) {
      throw new Error("已禁用写入，只能调用 plan_eco 预览：请服务端设置 JLC_EDA_ALLOW_APPLY=1 或使用 --allow-apply 启动。");
    }
    if (args.confirm !== true) throw new Error("apply_eco 会修改工程文件：必须显式传 confirm=true（建议先用 plan_eco 预览）");
    const before = await inspectProject(client, projectPath, { noCache, onProgress: log, scope: { allowWide: wideBackupAllowed() } });
    const plan = buildEcoPlan(before.ir, before.bom, before.run, {
      projectPath,
      includeCircuitRepair,
      autoValues: args.autoValues === true,
    });
    if (plan.patches.length === 0) {
      return { modified: false, message: "没有可执行的 ECO 补丁，未修改工程。", before: summarizeReport(before.report), plan };
    }
    const apply = await applyEcoPlan(client, plan, {
      backupRoot: join(process.cwd(), "data", "backups"),
      workDir: join(process.cwd(), "data", "tmp"),
      onProgress: log,
      syncPcb: isPcbConsistentWithSchematic(before.ir),
      beforeIr: before.ir,
      snapshot: { allowWide: wideBackupAllowed() },
    });
    const after = await inspectProject(client, projectPath, { noCache: true, onProgress: log, scope: { allowWide: wideBackupAllowed() } });
    const comparison = buildComparison(before.report, after.report, plan, apply);
    const html = renderHtmlReport({
      before: before.report,
      after: after.report,
      plan,
      apply,
      screenshots: { before: apply.screenshotBefore, after: apply.screenshotAfter },
    });
    const dir = join(process.cwd(), "data", "tmp", "copilot", `${basename(projectPath, ".eprj3")}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "result.json"), JSON.stringify({ before: before.report, plan, apply, after: after.report }, null, 2), "utf8");
    writeFileSync(join(dir, "compare.md"), comparison, "utf8");
    writeFileSync(join(dir, "report.html"), html, "utf8");
    writeFileSync(join(dir, "report-before.md"), reportToMarkdown(before.report), "utf8");
    writeFileSync(join(dir, "report-after.md"), reportToMarkdown(after.report), "utf8");
    return {
      modified: true,
      okCount: apply.results.filter((r) => r.ok).length,
      totalPatches: apply.results.length,
      backupDir: apply.snapshot?.backupDir ?? null,
      screenshots: { before: apply.screenshotBefore, after: apply.screenshotAfter },
      pcbSync: apply.pcbSync,
      before: summarizeReport(before.report),
      after: summarizeReport(after.report),
      deliverables: dir,
    };
  }
  throw new Error(`未知工具：${name}`);
}

function send(payload: unknown): void {
  process.stdout.write(JSON.stringify(payload) + "\n");
}

function reply(id: unknown, result: unknown): void {
  send({ jsonrpc: "2.0", id, result });
}

function replyError(id: unknown, code: number, message: string): void {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

let queue: Promise<void> = Promise.resolve();

function enqueue(task: () => Promise<void>): void {
  queue = queue.then(task).catch((error: unknown) => {
    process.stderr.write(`[mcp] 内部错误：${(error as Error).message}\n`);
  });
}

/** initialize / ping / tools/list / notifications 不属于执行类请求，无需排队。 */
function isFastRequest(line: string): boolean {
  try {
    const message = JSON.parse(line) as { method?: unknown };
    const method = typeof message.method === "string" ? message.method : "";
    return method === "initialize" || method === "ping" || method === "tools/list" || method.startsWith("notifications/");
  } catch {
    return true;
  }
}

async function handleMessage(line: string): Promise<void> {
  let message: { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> };
  try {
    message = JSON.parse(line) as typeof message;
  } catch {
    return;
  }
  const { id, method } = message;
  const isNotification = id === undefined || id === null;
  if (!method) return;

  try {
    if (method === "initialize") {
      const params = message.params ?? {};
      reply(id, {
        protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2024-11-05",
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
      });
      return;
    }
    if (method === "notifications/initialized" || method.startsWith("notifications/")) return;
    if (method === "ping") {
      reply(id, {});
      return;
    }
    if (method === "tools/list") {
      reply(id, { tools: TOOLS });
      return;
    }
    if (method === "tools/call") {
      const params = message.params ?? {};
      const toolName = String(params.name ?? "");
      const args = params.arguments;
      try {
        const result = await callTool(toolName, args);
        reply(id, {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          structuredContent: result,
          isError: false,
        });
      } catch (error) {
        reply(id, {
          content: [{ type: "text", text: `工具 ${toolName} 失败：${(error as Error).message}` }],
          isError: true,
        });
      }
      return;
    }
    if (!isNotification) replyError(id, -32601, `Method not found: ${method}`);
  } catch (error) {
    if (!isNotification) replyError(id, -32603, `Internal error: ${(error as Error).message}`);
  }
}

function main(): void {
  loadDotEnv();
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    // 协议控制类请求直接响应，不排在进行中的长任务（inspect/plan/apply）之后
    if (isFastRequest(trimmed)) void handleMessage(trimmed);
    else enqueue(() => handleMessage(trimmed));
  });
  rl.on("close", () => {
    void queue.then(() => process.exit(0));
  });
  process.stderr.write(`[mcp] ${SERVER_INFO.name} ${SERVER_INFO.version} 已启动（stdio）\n`);
}

const isEntry =
  process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isEntry) main();

// 保留给将来单元测试的导出
export { TOOLS, callTool, handleMessage, isFastRequest, applyWriteAllowed, SERVER_INFO };
