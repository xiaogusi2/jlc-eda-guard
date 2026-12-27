/**
 * 统一入口：
 *   npm run copilot -- --project <x.eprj3> [--desc "中文问题描述"] [--dry-run|--apply [--yes]]
 *                     [--interactive] [--only-bom] [--no-ai] [--no-vision] [--no-html] [--no-cache] [--out-dir dir]
 *
 * 一套核心代码（ProjectIR + 规则 + BOM + ECO + 报告），多端复用：
 *   - 默认：确定性体检 + 排障 + ECO 预览（dry-run）；配置了 AI_API_KEY 时追加语义审图（失败自动降级）
 *   - --apply：自动备份 → 前后截图 → 执行补丁 → 复检 → 对比 → HTML；配置 AI 时对 after.png 做视觉复核
 *   - --interactive：命令行对话模式（自然语言驱动：AI Tool Calling；无 Key 时本地确定性兜底）
 *   - 默认执行修复前需确认（交互输入 y 或 --yes 自动确认）。
 */
import { existsSync, mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { LcedaClient } from "../eda-bridge/client.js";
import { ensureCliPath } from "../eda-bridge/cli.js";
import { loadDotEnv } from "../agent/dotenv.js";
import { analyzeProject, type AgentCause } from "../agent/explain.js";
import { resolveAiConfig, type ToolDefinition } from "../agent/llm.js";
import { runToolLoop, semanticReview, visionReview, type AiResult, type AiSemanticReview, type AiVisionReview } from "../agent/ai.js";
import { inspectProject, isPcbConsistentWithSchematic, summarizeReport, type InspectOutcome } from "../core/pipeline.js";
import { applyEcoPlan, takeScreenshot } from "../eco/apply.js";
import { buildEcoPlan } from "../eco/planner.js";
import type { EcoApplyResult, EcoPlan } from "../eco/types.js";
import { buildComparison } from "../report/compare.js";
import { renderHtmlReport } from "../report/html.js";
import { reportToMarkdown } from "../report/markdown.js";

interface CopilotOptions {
  project: string;
  desc: string;
  apply: boolean;
  yes: boolean;
  outDir: string;
  noCache: boolean;
  includeCircuitRepair: boolean;
  html: boolean;
  interactive: boolean;
  ai: boolean;
  vision: boolean;
  aiCheck: boolean;
  forceBackup: boolean;
  autoValues: boolean;
}

/** 终端-friendly 的排障清单；已规划 ECO 的条目不再打印「建议：请人工…」 */
function formatCauseLines(causes: readonly AgentCause[]): string {
  return causes
    .map((c) => {
      const advice = c.manualAdvice ? `\n  建议：${c.manualAdvice}` : "";
      const fix = c.autoFix.length > 0 ? `\n  ECO：${c.autoFix.join("；")}` : "";
      return `- ${c.title}：${c.detail}${fix}${advice}`;
    })
    .join("\n");
}

function parseArgs(argv: readonly string[]): CopilotOptions {
  const options: CopilotOptions = {
    project: "",
    desc: "",
    apply: false,
    yes: false,
    outDir: "",
    noCache: false,
    includeCircuitRepair: true,
    html: true,
    interactive: false,
    ai: true,
    vision: true,
    aiCheck: false,
    forceBackup: false,
    autoValues: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    switch (arg) {
      case "--project":
      case "-p":
        options.project = argv[++i] ?? "";
        break;
      case "--desc":
      case "-d":
      case "--question":
        options.desc = argv[++i] ?? "";
        break;
      case "--apply":
        options.apply = true;
        break;
      case "--dry-run":
        options.apply = false;
        break;
      case "--yes":
      case "-y":
        options.yes = true;
        break;
      case "--interactive":
      case "-i":
        options.interactive = true;
        break;
      case "--no-ai":
        options.ai = false;
        break;
      case "--no-vision":
        options.vision = false;
        break;
      case "--ai-check":
        options.aiCheck = true;
        break;
      case "--out-dir":
        options.outDir = resolve(argv[++i] ?? "");
        break;
      case "--no-cache":
        options.noCache = true;
        break;
      case "--only-bom":
        options.includeCircuitRepair = false;
        break;
      case "--no-html":
        options.html = false;
        break;
      case "--force-backup":
        options.forceBackup = true;
        break;
      case "--auto-values":
        options.autoValues = true;
        break;
      case "--help":
      case "-h":
        printHelp();
        process.exit(0);
        break;
      default:
        if (arg.startsWith("-")) throw new Error(`未知参数：${arg}`);
        if (!options.project) options.project = arg;
        break;
    }
  }
  if (!options.project) throw new Error("缺少 --project <工程路径>");
  return options;
}

function printHelp(): void {
  process.stdout.write(
    [
      "用法：npm run copilot -- --project <工程.eprj3> [--desc \"中文问题描述\"] [--dry-run|--apply [--yes]]",
      "         [--interactive] [--only-bom] [--no-ai] [--no-vision] [--no-html] [--no-cache] [--out-dir dir]",
      "         [--ai-check]",
      "         [--force-backup] [--auto-values]",
      "",
      "默认 dry-run：只生成体检报告 + 排障结论 + ECO 修改清单，不改工程。",
      "--apply：自动备份 → 改前截图 → 执行 ECO 补丁 → 改后截图 → 复检 → 前后对比 → HTML 报告（需确认；--yes 自动确认）。",
      "--interactive：命令行对话模式（配置 AI_API_KEY 时启用自然语言 Tool Calling，无 Key 时本地确定性兜底）。",
      "--ai-check：真实 AI 联调（不修改工程）：语义审图 + 当前原理图截图视觉复核，输出 ai-review.json / ai-vision.json 与含 AI 板块的 report.html。",
      "AI 环境变量：AI_BASE_URL / AI_API_KEY / AI_MODEL（OpenAI 兼容接口；未配置或调用失败自动降级）；可在工作目录 .env 中配置（见 .env.example）。",
      "--force-backup：工程目录含多个 .eprj3 或超出备份预算（>2000 文件 / >500MB）时，手动确认强制备份（公共目录仍拒绝）。",
      "--auto-values：缺参数值时把推断值写入工程（默认仅在报告中给出建议值，不自动修改）。",
      "交付物默认打包到 data/tmp/copilot/<工程名>-<时间戳>/。",
    ].join("\n") + "\n",
  );
}

const log = (message: string): void => {
  process.stderr.write(`${message}\n`);
};

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

interface Bundle {
  dir: string;
  files: Record<string, string>;
  writeJson: (name: string, value: unknown) => string;
  writeText: (name: string, value: string) => string;
}

function makeBundle(projectPath: string, outDir: string): Bundle {
  const stamp = timestamp();
  const dir = outDir || join(process.cwd(), "data", "tmp", "copilot", `${basename(projectPath, ".eprj3")}-${stamp}`);
  mkdirSync(dir, { recursive: true });
  const files: Record<string, string> = {};
  const writeJson = (name: string, value: unknown): string => {
    const path = join(dir, name);
    writeFileSync(path, JSON.stringify(value, null, 2), "utf8");
    files[name] = path;
    return path;
  };
  const writeText = (name: string, value: string): string => {
    const path = join(dir, name);
    writeFileSync(path, value, "utf8");
    files[name] = path;
    return path;
  };
  return { dir, files, writeJson, writeText };
}

interface CopilotState {
  client: LcedaClient;
  projectPath: string;
  options: CopilotOptions;
  bundle: Bundle;
  before: InspectOutcome;
  after: InspectOutcome | null;
  planBefore: EcoPlan;
  planAfter: EcoPlan | null;
  /** 最新一次体检结果与对应计划（AI 工具刷新、复检后更新；apply 一律以它们为准） */
  latest: InspectOutcome;
  latestPlan: EcoPlan;
  applyResult: EcoApplyResult | null;
  comparisonMd: string | null;
  aiSemantic: AiResult<AiSemanticReview> | null;
  aiVision: AiResult<AiVisionReview> | null;
  /** dry-run / --ai-check 时用于报告展示的当前原理图截图 */
  beforeScreenshot: string | null;
}

async function doInspect(client: LcedaClient, projectPath: string, noCache: boolean, allowWide: boolean): Promise<InspectOutcome> {
  return inspectProject(client, projectPath, { noCache, onProgress: log, scope: { allowWide } });
}

function buildPlan(stateProbe: InspectOutcome, projectPath: string, includeCircuitRepair: boolean): EcoPlan {
  return buildPlanFor(stateProbe, projectPath, includeCircuitRepair, false);
}

function buildPlanFor(
  stateProbe: InspectOutcome,
  projectPath: string,
  includeCircuitRepair: boolean,
  autoValues: boolean,
): EcoPlan {
  return buildEcoPlan(stateProbe.ir, stateProbe.bom, stateProbe.run, { projectPath, includeCircuitRepair, autoValues });
}

function planSummaryLines(plan: EcoPlan): string[] {
  return [
    `即将执行 ${String(plan.patches.length)} 条 ECO 修改（修改前会自动整目录快照备份）：`,
    ...plan.patches.map((p, i) => `  ${String(i + 1)}. [${p.kind}] ${p.target} —— ${p.title}`),
  ];
}

async function confirmApply(plan: EcoPlan, description: string): Promise<boolean> {
  if (plan.patches.length === 0) return false;
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    if (description) process.stdout.write(`原始需求：${description}\n`);
    process.stdout.write(`${planSummaryLines(plan).join("\n")}\n`);
    const answer = await rl.question("确认执行以上修改？请输入 y 确认，其他任意输入将取消：");
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

/** 执行修复 + 复检 + 对比 + 可选视觉复核，并把文件写入 bundle。 */
async function performApply(state: CopilotState, autoConfirm: boolean): Promise<void> {
  const probe = state.latest;
  const plan = state.latestPlan;
  if (plan.patches.length === 0) {
    log("[copilot] 没有可执行的 ECO 补丁，未修改工程");
    return;
  }
  if (!state.options.yes && !autoConfirm) {
    const ok = await confirmApply(plan, state.options.desc);
    if (!ok) {
      log("[copilot] 已取消执行（未修改工程）");
      return;
    }
  }
  const applyResult = await applyEcoPlan(state.client, plan, {
    backupRoot: join(process.cwd(), "data", "backups"),
    workDir: join(process.cwd(), "data", "tmp"),
    onProgress: log,
    syncPcb: isPcbConsistentWithSchematic(probe.ir),
    beforeIr: probe.ir,
    snapshot: { allowWide: state.options.forceBackup },
  });
  state.applyResult = applyResult;
  state.bundle.writeJson("apply.json", applyResult);
  const after = await doInspect(state.client, state.projectPath, true, state.options.forceBackup);
  state.after = after;
  state.planAfter = buildPlanFor(after, state.projectPath, state.options.includeCircuitRepair, state.options.autoValues);
  state.latest = after;
  state.latestPlan = state.planAfter;
  state.comparisonMd = buildComparison(probe.report, after.report, plan, applyResult);
  state.bundle.writeJson("after.json", after.report);
  state.bundle.writeText("report-after.md", reportToMarkdown(after.report));
  state.bundle.writeText("compare.md", state.comparisonMd);

  if (state.options.ai && state.options.vision && resolveAiConfig() && applyResult.screenshotAfter) {
    state.aiVision = await visionReview({
      images: [{ path: applyResult.screenshotAfter, label: "修复后原理图" }],
      ...(state.options.desc ? { focus: state.options.desc } : {}),
    });
    state.bundle.writeJson("ai-vision.json", state.aiVision);
  }
}

function writeFinalDeliverables(state: CopilotState): void {
  const { before, after, planBefore, planAfter, applyResult, bundle } = state;
  const result = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    mode: resolveAiConfig() && state.options.ai ? "hybrid-ai+deterministic" : "deterministic-no-llm",
    projectPath: state.projectPath,
    description: state.options.desc,
    before: summarizeReport(before.report),
    plan: planBefore.summary,
    consultation: analyzeProject({
      projectPath: state.projectPath,
      run: before.run,
      bom: before.bom,
      plan: planBefore,
      ...(state.options.desc ? { question: state.options.desc } : {}),
    }),
    ai: { semantic: state.aiSemantic, vision: state.aiVision },
    applied: applyResult
      ? {
          results: applyResult.results,
          backupDir: applyResult.snapshot?.backupDir ?? null,
          screenshotBefore: applyResult.screenshotBefore ?? null,
          screenshotAfter: applyResult.screenshotAfter ?? null,
          pcbSync: applyResult.pcbSync,
          after: after ? summarizeReport(after.report) : null,
          remainingPlan: planAfter?.summary ?? null,
        }
      : null,
  };
  bundle.writeJson("result.json", result);
  if (state.options.html) {
    const html = renderHtmlReport({
      before: before.report,
      after: after?.report ?? null,
      plan: planBefore,
      apply: applyResult,
      consultation: analyzeProject({
        projectPath: state.projectPath,
        run: before.run,
        bom: before.bom,
        plan: planBefore,
        ...(state.options.desc ? { question: state.options.desc } : {}),
      }),
      ai: { semantic: state.aiSemantic, vision: state.aiVision },
      screenshots: {
        before: applyResult?.screenshotBefore ?? state.beforeScreenshot ?? null,
        after: applyResult?.screenshotAfter ?? null,
      },
    });
    bundle.writeText("report.html", html);
  }
}

function printReport(state: CopilotState): void {
  const { before, after, planBefore, applyResult, aiSemantic, aiVision } = state;
  const lines: string[] = [];
  lines.push(`工程：${before.report.project.name}`);
  lines.push(`问题描述：${state.options.desc || "（未提供，输出全面解读）"}`);
  lines.push(`体检结论：${before.report.summary.verdict.toUpperCase()}（错误 ${String(before.report.summary.counts.error)} · 警告 ${String(before.report.summary.counts.warn)}）`);
  const consultation = analyzeProject({
    projectPath: state.projectPath,
    run: before.run,
    bom: before.bom,
    plan: planBefore,
    ...(state.options.desc ? { question: state.options.desc } : {}),
  });
  lines.push(`排障摘要：${consultation.summary.split("\n")[0] ?? ""}`);
  lines.push(`ECO 方案：${String(planBefore.patches.length)} 条（${Object.entries(planBefore.summary.byKind).map(([k, v]) => `${k}×${String(v)}`).join("、") || "无"}）`);
  for (const [index, patch] of planBefore.patches.entries()) {
    lines.push(`  ${String(index + 1)}. [${patch.kind}] ${patch.title} —— ${patch.detail}`);
  }
  if (aiSemantic) {
    lines.push(aiSemantic.ok ? `AI 语义审图（${aiSemantic.model}）：${aiSemantic.summary}` : `AI 语义审图未执行/已降级：${aiSemantic.error}`);
  }
  if (applyResult) {
    const okCount = applyResult.results.filter((r) => r.ok).length;
    lines.push(`执行结果：${String(okCount)}/${String(applyResult.results.length)} 条成功`);
    if (after) {
      lines.push(
        `修复后：${after.report.summary.verdict.toUpperCase()}（错误 ${String(before.report.summary.counts.error)} → ${String(after.report.summary.counts.error)}，警告 ${String(before.report.summary.counts.warn)} → ${String(after.report.summary.counts.warn)}）`,
      );
    }
  } else {
    lines.push("（dry-run：未修改工程；加 --apply 执行修复并生成前后对比）");
  }
  if (aiVision) {
    lines.push(aiVision.ok ? `AI 视觉复核（${aiVision.model}）：${aiVision.summary}` : `AI 视觉复核未执行/已降级：${aiVision.error}`);
  }
  lines.push(`交付目录：${state.bundle.dir}`);
  for (const [name, path] of Object.entries(state.bundle.files)) {
    lines.push(`  - ${name}：${path}`);
  }
  if (state.bundle.files["report.html"]) lines.push(`HTML 报告：${state.bundle.files["report.html"]}`);
  process.stdout.write(lines.join("\n") + "\n");
}

function agentTools(): ToolDefinition[] {
  const noProps = { type: "object", properties: {} };
  return [
    {
      type: "function",
      function: {
        name: "inspect_project",
        description: "重新体检工程：提取 ProjectIR、跑 6 条确定性规则、BOM 审计，返回结论、计数与问题列表。",
        parameters: noProps,
      },
    },
    {
      type: "function",
      function: {
        name: "audit_bom",
        description: "BOM 审计：缺立创编号/参数值、扩展库物料、基础库平替建议与预计节省换料费。",
        parameters: noProps,
      },
    },
    {
      type: "function",
      function: {
        name: "plan_eco",
        description: "只读生成 ECO 修改清单（dry-run），不修改工程。",
        parameters: noProps,
      },
    },
    {
      type: "function",
      function: {
        name: "apply_eco",
        description: "执行 ECO 修复（自动备份 + 前后截图 + 复检 + 对比报告）。会修改工程，必须传 confirm=true；未获用户确认时先询问用户。",
        parameters: {
          type: "object",
          properties: { confirm: { type: "boolean", description: "必须为 true 才会修改工程" } },
          required: ["confirm"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "vision_review",
        description: "对最近一次修复后的原理图截图做视觉复核（检查压字、可读性、方向等）；尚未修复时返回提示。",
        parameters: {
          type: "object",
          properties: { focus: { type: "string", description: "重点检查内容" } },
        },
      },
    },
  ];
}

async function interactiveLoop(state: CopilotState): Promise<void> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ai = resolveAiConfig();
  const systemPrompt = [
    "你是嘉立创 EDA 专业版 .eprj3 工程审图排雷与 ECO 修复助手，掌握一套确定性工具（体检、BOM 审计、ECO 方案、执行修复、视觉复核）。",
    "根据用户中文需求自主调用合适工具，最后用简洁中文总结：发现了什么、做了什么、结果如何、接下来需要人工确认什么。",
    "重要：apply_eco 会修改工程，必须用户明确同意（或用户已用 --yes 授权自动确认）才能传 confirm=true；不确定时先给出 plan_eco 并询问。",
    "不要编造工具结果；工具返回 JSON 或文本，按实际内容回答。",
  ].join("\n");
  const transcriptPath = join(state.bundle.dir, "chat.jsonl");
  try {
    process.stdout.write(
      [
        "",
        `进入交互模式（${ai ? `AI：${ai.model} @ ${ai.baseUrl}` : "未配置 AI_API_KEY，使用本地确定性兜底"}）。`,
        "输入问题（如“帮我体检并修复安全问题，把扩展库换成基础库”）；输入 exit 退出。",
        "",
      ].join("\n"),
    );
    for (;;) {
      const question = (await rl.question("你> ")).trim();
      if (!question) continue;
      if (/^(exit|quit|退出|再见)$/i.test(question)) break;
      appendFileSync(transcriptPath, JSON.stringify({ at: new Date().toISOString(), role: "user", text: question }) + "\n", "utf8");
      state.options.desc = question;

      // 仅当问题以明确的执行指令开头、且不含疑问/咨询语义时才触发确认执行
      const wantsApply =
        /^(请|帮我|直接|现在)?\s*(修复|执行|应用|apply|修好|改好|自动修复|自动修)/i.test(question) &&
        !/怎么|如何|是否|能否|可以吗|为什么|？|\?/i.test(question);
      if (ai) {
        const executor = async (name: string, argsJson: string): Promise<string> => {
          if (name === "inspect_project") {
            const fresh = await doInspect(state.client, state.projectPath, true, state.options.forceBackup);
            const freshPlan = buildPlanFor(fresh, state.projectPath, state.options.includeCircuitRepair, state.options.autoValues);
            state.latest = fresh;
            state.latestPlan = freshPlan;
            state.planAfter = freshPlan;
            return JSON.stringify({ summary: summarizeReport(fresh.report), findings: fresh.run.findings });
          }
          if (name === "audit_bom") {
            return JSON.stringify(state.latest.bom);
          }
          if (name === "plan_eco") {
            const fresh = await doInspect(state.client, state.projectPath, true, state.options.forceBackup);
            const freshPlan = buildPlanFor(fresh, state.projectPath, state.options.includeCircuitRepair, state.options.autoValues);
            state.latest = fresh;
            state.latestPlan = freshPlan;
            state.planAfter = freshPlan;
            return JSON.stringify(freshPlan);
          }
          if (name === "apply_eco") {
            let parsed: { confirm?: unknown } = {};
            try {
              parsed = JSON.parse(argsJson || "{}") as { confirm?: unknown };
            } catch {
              parsed = {};
            }
            if (parsed.confirm !== true) return JSON.stringify({ executed: false, message: "apply_eco 需要 confirm=true；请先向用户确认。" });
            if (!state.options.yes) {
              process.stdout.write(`AI 请求执行 ECO 修改。\n${planSummaryLines(state.latestPlan).join("\n")}\n`);
              const answer = await rl.question("确认执行以上修改？请输入 y 确认，其他任意输入将取消：");
              if (!/^y(es)?$/i.test(answer.trim())) return JSON.stringify({ executed: false, message: "用户已取消修改。" });
            }
            await performApply(state, true);
            return JSON.stringify({
              executed: state.applyResult !== null,
              apply: state.applyResult
                ? {
                    results: state.applyResult.results.map((r) => ({ kind: r.kind, target: r.target, ok: r.ok, message: r.message })),
                    after: state.after ? summarizeReport(state.after.report) : null,
                    backupDir: state.applyResult.snapshot?.backupDir ?? null,
                  }
                : null,
              vision: state.aiVision ?? null,
              comparison: state.comparisonMd,
            });
          }
          if (name === "vision_review") {
            if (!state.applyResult?.screenshotAfter) return JSON.stringify({ executed: false, message: "尚无修改后截图；请先 apply_eco 再复核。" });
            let focus = "";
            try {
              focus = String((JSON.parse(argsJson || "{}") as { focus?: unknown }).focus ?? "");
            } catch {
              focus = "";
            }
            const result = await visionReview({
              images: [{ path: state.applyResult.screenshotAfter, label: "修复后原理图" }],
              ...(focus ? { focus } : {}),
            });
            state.aiVision = result;
            state.bundle.writeJson("ai-vision.json", result);
            return JSON.stringify(result);
          }
          return JSON.stringify({ error: `未知工具：${name}` });
        };
        const outcome = await runToolLoop({
          question,
          systemPrompt,
          tools: agentTools(),
          executor,
          maxRounds: 8,
        });
        appendFileSync(transcriptPath, JSON.stringify({ at: new Date().toISOString(), role: "assistant", outcome }) + "\n", "utf8");
        if (outcome.ok) {
          for (const step of outcome.steps) {
            process.stdout.write(`  · 调用 ${step.tool}(${step.arguments}) → ${step.result.slice(0, 160)}${step.result.length > 160 ? "…" : ""}\n`);
          }
          process.stdout.write(`AI：${outcome.finalText || "（无文本回复）"}\n\n`);
        } else {
          process.stdout.write(`AI 调用失败，已降级到本地确定性解读：${outcome.error}\n`);
          const fallback = analyzeProject({
            projectPath: state.projectPath,
            run: state.latest.run,
            bom: state.latest.bom,
            plan: state.latestPlan,
            question,
          });
          process.stdout.write(`${fallback.summary}\n${formatCauseLines(fallback.causes)}\n\n`);
        }
      } else {
        const answer = analyzeProject({
          projectPath: state.projectPath,
          run: state.latest.run,
          bom: state.latest.bom,
          plan: state.latestPlan,
          question,
        });
        process.stdout.write(`\n${answer.summary}\n`);
        process.stdout.write(formatCauseLines(answer.causes) + "\n");
        appendFileSync(transcriptPath, JSON.stringify({ at: new Date().toISOString(), role: "assistant", mode: "deterministic", summary: answer.summary }) + "\n", "utf8");
        if (wantsApply && state.latestPlan.patches.length > 0) {
          const answerConfirm = await rl.question(`检测到修复意图，是否执行 ${String(state.latestPlan.patches.length)} 条 ECO 补丁？[y/N] `);
          if (/^y(es)?$/i.test(answerConfirm.trim())) {
            await performApply(state, true);
            process.stdout.write(
              state.applyResult
                ? `已执行：${String(state.applyResult.results.filter((r) => r.ok).length)}/${String(state.applyResult.results.length)} 成功；复检：${state.after?.report.summary.verdict.toUpperCase() ?? "?"}（错误 ${String(state.after?.report.summary.counts.error ?? "?")}，警告 ${String(state.after?.report.summary.counts.warn ?? "?")}）\n`
                : "未执行。\n",
            );
          }
        }
        process.stdout.write("\n");
      }
    }
  } finally {
    rl.close();
  }
  writeFinalDeliverables(state);
  printReport(state);
}

async function main(): Promise<void> {
  const loadedKeys = loadDotEnv();
  if (loadedKeys.length > 0) log(`[copilot] 已加载 .env（${loadedKeys.join(", ")}）`);
  const options = parseArgs(process.argv.slice(2));
  if (/^https?:\/\//i.test(options.project)) {
    throw new Error("暂不支持在线工程标识/URL：请先在嘉立创 EDA 中下载 .eprj3 到本地，再传入本地路径。");
  }
  const projectPath = resolve(options.project);
  if (!existsSync(projectPath)) throw new Error(`工程文件不存在：${projectPath}`);
  await ensureCliPath();

  const client = new LcedaClient({ workDir: join(process.cwd(), "data", "tmp") });
  const before = await inspectProject(client, projectPath, {
    noCache: options.noCache,
    onProgress: log,
    scope: { allowWide: options.forceBackup },
  });
  const planBefore = buildPlanFor(before, projectPath, options.includeCircuitRepair, options.autoValues);

  const aiConfigured = options.ai && resolveAiConfig() !== null;
  let aiSemantic: AiResult<AiSemanticReview> | null = null;
  if (aiConfigured) {
    log("[copilot] AI 语义审图…");
    aiSemantic = await semanticReview({
      ir: before.ir,
      run: before.run,
      bom: before.bom,
      ...(options.desc ? { question: options.desc } : {}),
    });
    if (!aiSemantic.ok) log(`[copilot] AI 语义审图失败，已降级：${aiSemantic.error}`);
  } else if (options.ai) {
    log("[copilot] 未配置 AI_API_KEY：跳过 AI 语义审图，使用本地确定性兜底");
  }

  const bundle = makeBundle(projectPath, options.outDir);
  bundle.writeJson("before.json", before.report);
  bundle.writeText("report-before.md", reportToMarkdown(before.report));
  bundle.writeJson("plan.json", planBefore);
  bundle.writeJson("consultation.json", analyzeProject({
    projectPath,
    run: before.run,
    bom: before.bom,
    plan: planBefore,
    ...(options.desc ? { question: options.desc } : {}),
  }));
  if (aiSemantic) bundle.writeJson("ai-review.json", aiSemantic);

  const state: CopilotState = {
    client,
    projectPath,
    options,
    bundle,
    before,
    after: null,
    planBefore,
    planAfter: null,
    latest: before,
    latestPlan: planBefore,
    applyResult: null,
    comparisonMd: null,
    aiSemantic,
    aiVision: null,
    beforeScreenshot: null,
  };

  if (options.aiCheck) {
    if (!resolveAiConfig()) {
      throw new Error("--ai-check 需要配置 AI_API_KEY（可在工作目录 .env 中填写 AI_BASE_URL / AI_API_KEY / AI_MODEL，参考 .env.example）");
    }
    log("[copilot] AI 联调：导出当前原理图截图并做视觉复核…");
    state.beforeScreenshot = await client.withSession(projectPath, (session) =>
      takeScreenshot(client, session, join(process.cwd(), "data", "tmp", "ai-check"), `${basename(projectPath, ".eprj3")}-before`),
    );
    if (options.vision && state.beforeScreenshot) {
      state.aiVision = await visionReview({
        images: [{ path: state.beforeScreenshot, label: "当前原理图" }],
        ...(options.desc ? { focus: options.desc } : {}),
      });
      bundle.writeJson("ai-vision.json", state.aiVision);
    } else if (options.vision) {
      log("[copilot] 截图失败，跳过视觉复核");
    }
    writeFinalDeliverables(state);
    printReport(state);
    return;
  }

  if (options.interactive) {
    await interactiveLoop(state);
    return;
  }

  if (options.apply) {
    if (planBefore.patches.length === 0) {
      process.stdout.write("没有可执行的 ECO 补丁，未修改工程。\n");
    } else {
      if (!options.yes) {
        if (!process.stdin.isTTY) {
          throw new Error("执行修复需要确认：非交互环境请加 --yes 自动确认（或先 --dry-run 预览）");
        }
        const answer = await confirmApply(planBefore, options.desc);
        if (!answer) {
          process.stdout.write("已取消执行（未修改工程）。\n");
          process.exit(0);
        }
      }
      await performApply(state, true);
    }
  }

  writeFinalDeliverables(state);
  printReport(state);
}

main().catch((error: unknown) => {
  process.stderr.write(`[copilot] 失败：${(error as Error).message}\n`);
  process.exitCode = 1;
});
