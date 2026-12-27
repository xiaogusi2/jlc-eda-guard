/**
 * `npm run inspect -- --project <x.eprj3>`
 * 一条命令完成：提取 ProjectIR -> 跑 6 条确定性规则 -> 输出 JSON + Markdown 体检报告。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { loadDotEnv } from "../agent/dotenv.js";
import { LcedaClient } from "../eda-bridge/client.js";
import { ensureCliPath } from "../eda-bridge/cli.js";
import { auditBom } from "../bom/audit.js";
import { extractProjectIR } from "../eprj3/ir-extractor.js";
import { buildReport, reportToMarkdown } from "../report/markdown.js";
import { ALL_RULES, runRules } from "../rules/index.js";

interface CliOptions {
  project: string;
  jsonPath?: string;
  markdownPath?: string;
  outDir: string;
  noCache: boolean;
  forceBackup: boolean;
}

function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = {
    project: "",
    outDir: join(process.cwd(), "data", "tmp", "reports"),
    noCache: false,
    forceBackup: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    switch (arg) {
      case "--project":
      case "-p":
        options.project = argv[++i] ?? "";
        break;
      case "--json":
        options.jsonPath = argv[++i] ?? "";
        break;
      case "--md":
      case "--markdown":
        options.markdownPath = argv[++i] ?? "";
        break;
      case "--out-dir":
        options.outDir = resolve(argv[++i] ?? options.outDir);
        break;
      case "--no-cache":
        options.noCache = true;
        break;
      case "--force-backup":
        options.forceBackup = true;
        break;
      case "--help":
      case "-h":
        printHelp();
        process.exit(0);
        break;
      default:
        if (arg.startsWith("-")) {
          throw new Error(`未知参数：${arg}`);
        }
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
      "用法：npm run inspect -- --project <工程.eprj3> [--json out.json] [--md out.md] [--out-dir dir] [--no-cache] [--force-backup]",
      "",
      "输出：data/tmp/reports/<工程名>-<时间戳>.json 与 .md",
    ].join("\n") + "\n",
  );
}

async function main(): Promise<void> {
  const loadedKeys = loadDotEnv();
  if (loadedKeys.length > 0) process.stderr.write(`[inspect] 已加载 .env（${loadedKeys.join(", ")}）\n`);
  const options = parseArgs(process.argv.slice(2));
  const projectPath = resolve(options.project);
  await ensureCliPath();

  const client = new LcedaClient({ workDir: join(process.cwd(), "data", "tmp") });
  const log = (message: string): void => {
    process.stderr.write(`${message}\n`);
  };

  log(`[inspect] 工程：${projectPath}`);
  const { ir, fromCache, cachePath } = await extractProjectIR(client, projectPath, {
    noCache: options.noCache,
    onProgress: log,
    scope: { allowWide: options.forceBackup },
  });
  log(`[inspect] IR ${fromCache ? "来自缓存" : "新提取"}：${cachePath}`);

  const run = runRules(ir);
  const bom = auditBom(ir);
  const report = buildReport(ir, run, bom);

  const stem = `${basename(projectPath, ".eprj3")}-${timestamp()}`;
  mkdirSync(options.outDir, { recursive: true });
  const jsonPath = resolve(options.jsonPath ?? join(options.outDir, `${stem}.json`));
  const markdownPath = resolve(options.markdownPath ?? join(options.outDir, `${stem}.md`));
  writeFileSync(jsonPath, JSON.stringify(report, null, 2), "utf8");
  writeFileSync(markdownPath, reportToMarkdown(report), "utf8");

  process.stdout.write(
    [
      `工程：${report.project.name}`,
      `器件 ${String(report.project.componentCount)} / 网络 ${String(report.project.netCount)} / PCB 器件 ${String(report.project.pcbComponentCount)}`,
      `结论：${report.summary.verdict.toUpperCase()}（错误 ${String(report.summary.counts.error)} · 警告 ${String(report.summary.counts.warn)} · 提示 ${String(report.summary.counts.info)}）`,
      `BOM：缺编号 ${String(bom.totals.missingLcsc)} · 缺值 ${String(bom.totals.missingValue)} · 扩展/未知库 ${String(bom.totals.extendedOrUnknown)} · 可平替 ${String(bom.totals.substitutableCount)} 件（预计单次下单省换料费 ¥${bom.totals.estimatedChangeoverSaving.toFixed(2)}）`,
      `JSON：${jsonPath}`,
      `Markdown：${markdownPath}`,
    ].join("\n") + "\n",
  );
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

main().catch((error: unknown) => {
  process.stderr.write(`[inspect] 失败：${(error as Error).message}\n`);
  process.exitCode = 1;
});
