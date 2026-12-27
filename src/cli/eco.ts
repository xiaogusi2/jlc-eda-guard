/**
 * `npm run eco -- --project <x.eprj3> [--apply]`
 *
 * 默认 dry-run：只读提取 + 规则 + BOM 审计，输出结构化修改清单（Diff），不动工程。
 * --apply：备份目录 → 改前截图 → 逐条补丁 → 改后截图 → 复检（规则 + 官方 DRC + BOM）→ 对比报告。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { loadDotEnv } from "../agent/dotenv.js";
import { LcedaClient } from "../eda-bridge/client.js";
import { ensureCliPath } from "../eda-bridge/cli.js";
import { auditBom } from "../bom/audit.js";
import { applyEcoPlan } from "../eco/apply.js";
import { buildEcoPlan } from "../eco/planner.js";
import type { EcoPlan } from "../eco/types.js";
import { extractProjectIR } from "../eprj3/ir-extractor.js";
import { buildComparison } from "../report/compare.js";
import { buildReport, reportToMarkdown, type ReportData } from "../report/markdown.js";
import { runRules } from "../rules/index.js";

interface EcoOptions {
  project: string;
  apply: boolean;
  yes: boolean;
  outDir: string;
  noCache: boolean;
  includeCircuitRepair: boolean;
  forceBackup: boolean;
  autoValues: boolean;
}

function parseArgs(argv: readonly string[]): EcoOptions {
  const options: EcoOptions = {
    project: "",
    apply: false,
    yes: false,
    outDir: join(process.cwd(), "data", "tmp", "reports"),
    noCache: false,
    includeCircuitRepair: true,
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
      case "--out-dir":
        options.outDir = resolve(argv[++i] ?? options.outDir);
        break;
      case "--no-cache":
        options.noCache = true;
        break;
      case "--only-bom":
        options.includeCircuitRepair = false;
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
      "用法：npm run eco -- --project <工程.eprj3> [--dry-run] [--apply [--yes]] [--only-bom] [--no-cache] [--out-dir dir] [--force-backup] [--auto-values]",
      "",
      "默认 dry-run：输出修改清单，不改工程。",
      "--apply：备份 + 改前截图 + 执行补丁 + 改后截图 + 复检对比报告；需交互输入 y 确认，或加 --yes 自动确认（非交互环境必须 --yes）。",
      "--only-bom：只做属性/BOM 平替写入，不新增器件。",
      "--force-backup：工程目录含多个 .eprj3 或超出备份预算（>2000 文件 / >500MB）时，手动确认强制备份（公共目录仍拒绝）。",
      "--auto-values：缺参数值时不再只写建议，而是自动把推断值写入工程（需人工确认）。",
    ].join("\n") + "\n",
  );
}

const log = (message: string): void => {
  process.stderr.write(`${message}\n`);
};

async function confirmApply(plan: EcoPlan): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.stdout.write(
      [
        `即将执行 ${String(plan.patches.length)} 条 ECO 修改（修改前会自动整目录快照备份）：`,
        ...plan.patches.map((p, i) => `  ${String(i + 1)}. [${p.kind}] ${p.target} —— ${p.title}`),
      ].join("\n") + "\n",
    );
    const answer = await rl.question("确认执行以上修改？请输入 y 确认，其他任意输入将取消：");
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

async function inspect(client: LcedaClient, projectPath: string, noCache: boolean, allowWide: boolean): Promise<ReportData> {
  const { ir } = await extractProjectIR(client, projectPath, { noCache, onProgress: log, scope: { allowWide } });
  const run = runRules(ir);
  return buildReport(ir, run, auditBom(ir));
}

async function main(): Promise<void> {
  const loadedKeys = loadDotEnv();
  if (loadedKeys.length > 0) log(`[eco] 已加载 .env（${loadedKeys.join(", ")}）`);
  const options = parseArgs(process.argv.slice(2));
  const projectPath = resolve(options.project);
  await ensureCliPath();
  const client = new LcedaClient({ workDir: join(process.cwd(), "data", "tmp") });

  log(`[eco] 工程：${projectPath}`);
  const { ir } = await extractProjectIR(client, projectPath, { noCache: options.noCache, onProgress: log, scope: { allowWide: options.forceBackup } });
  const run = runRules(ir);
  const bom = auditBom(ir);
  const before = buildReport(ir, run, bom);
  const plan = buildEcoPlan(ir, bom, run, {
    projectPath,
    includeCircuitRepair: options.includeCircuitRepair,
    autoValues: options.autoValues,
  });

  mkdirSync(options.outDir, { recursive: true });
  const stem = `${basename(projectPath, ".eprj3")}-${timestamp()}`;
  const planPath = join(options.outDir, `${stem}-eco-plan.json`);
  writeFileSync(planPath, JSON.stringify(plan, null, 2), "utf8");

  process.stdout.write(
    [
      `工程：${before.project.name}`,
      `结论：${before.summary.verdict.toUpperCase()}（错误 ${String(before.summary.counts.error)} · 警告 ${String(before.summary.counts.warn)}）`,
      `修改清单：${String(plan.summary.total)} 条（${Object.entries(plan.summary.byKind).map(([k, v]) => `${k}×${String(v)}`).join("、") || "无"}）`,
      ...plan.patches.map((patch, index) => `  ${String(index + 1)}. [${patch.kind}] ${patch.title} —— ${patch.detail}`),
      `清单 JSON：${planPath}`,
    ].join("\n") + "\n",
  );

  if (!options.apply) {
    process.stdout.write("\n（dry-run：未修改工程；加 --apply 执行）\n");
    return;
  }

  if (plan.patches.length === 0) {
    process.stdout.write("没有可执行的 ECO 补丁，未修改工程。\n");
    return;
  }
  if (!options.yes) {
    if (!process.stdin.isTTY) {
      throw new Error("执行修复需要确认：非交互环境请加 --yes 自动确认（或先 --dry-run 预览）");
    }
    const confirmed = await confirmApply(plan);
    if (!confirmed) {
      process.stdout.write("已取消执行（未修改工程）。\n");
      return;
    }
  }

  // 修复前检测 PCB 是否与原理图一致：原生 DRC 报了 Netlist Error 说明原本就不同步，
  // 此时自动 importChanges 会按原理图重排未匹配器件，旧走线残留导致大量布线类 DRC 噪声，
  // 因此跳过同步并在对比报告中明确标注“待手动更新 PCB”。
  const pcbWasConsistent = !ir.nativeDrc.pcb.some(
    (v) => /netlist/i.test(String(v.errorType ?? "")) || /import changes/i.test(String(v.rule ?? "")),
  );

  const apply = await applyEcoPlan(client, plan, {
    backupRoot: join(process.cwd(), "data", "backups"),
    workDir: join(process.cwd(), "data", "tmp"),
    onProgress: log,
    syncPcb: pcbWasConsistent,
    beforeIr: ir,
    snapshot: { allowWide: options.forceBackup },
  });

  const afterReport = await inspect(client, projectPath, true, options.forceBackup);
  const afterMarkdown = reportToMarkdown(afterReport);
  const afterJson = join(options.outDir, `${stem}-after.json`);
  const afterMd = join(options.outDir, `${stem}-after.md`);
  writeFileSync(afterJson, JSON.stringify(afterReport, null, 2), "utf8");
  writeFileSync(afterMd, afterMarkdown, "utf8");

  const comparison = buildComparison(before, afterReport, plan, apply);
  const comparePath = join(options.outDir, `${stem}-compare.md`);
  writeFileSync(comparePath, comparison, "utf8");

  const okCount = apply.results.filter((r) => r.ok).length;
  process.stdout.write(
    [
      "",
      `执行结果：${String(okCount)}/${String(apply.results.length)} 条成功`,
      ...apply.results.map((r) => `  ${r.ok ? "✅" : "❌"} [${r.kind}] ${r.target}：${r.message}`),
      `备份：${apply.snapshot?.backupDir ?? "无"}`,
      `截图：${apply.screenshotBefore ?? "未取到"} → ${apply.screenshotAfter ?? "未取到"}`,
      `修复后报告：${afterMd}`,
      `对比报告：${comparePath}`,
      `结论：${before.summary.verdict.toUpperCase()} → ${afterReport.summary.verdict.toUpperCase()}（错误 ${String(before.summary.counts.error)} → ${String(afterReport.summary.counts.error)}，警告 ${String(before.summary.counts.warn)} → ${String(afterReport.summary.counts.warn)}）`,
    ].join("\n") + "\n",
  );
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

main().catch((error: unknown) => {
  process.stderr.write(`[eco] 失败：${(error as Error).message}\n`);
  process.exitCode = 1;
});
