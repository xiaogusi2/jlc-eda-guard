/**
 * 真实工程批量体检（dry-run，不做任何修改）。
 *
 * 用法：
 *   npx tsx scripts/benchmark.ts [--dir _test/real-boards] [--out docs/benchmark.md] [--no-cache] [--only <路径子串>]
 *
 * 流程：递归扫描目录下所有 *.eprj3 工程 → 逐个 inspectProject（含 BOM 审计）
 *       → buildEcoPlan 生成 --dry-run 修复方案（不执行）→ 输出 docs/benchmark.md。
 * 每个工程使用独立 CLI 会话（open → invoke → finally close --destroy）。
 */
import { readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { LcedaClient } from "../src/eda-bridge/client.js";
import { inspectProject } from "../src/core/pipeline.js";
import { buildEcoPlan } from "../src/eco/planner.js";
import type { EcoPlan } from "../src/eco/types.js";
import { verdictPlain } from "../src/report/labels.js";

interface Args {
  dir: string;
  out: string;
  noCache: boolean;
  only?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { dir: "_test/real-boards", out: "docs/benchmark.md", noCache: true };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = (): string => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`缺少参数值：${arg}`);
      return value;
    };
    if (arg === "--dir") args.dir = next();
    else if (arg === "--out") args.out = next();
    else if (arg === "--only") args.only = next();
    else if (arg === "--no-cache") args.noCache = true;
    else if (arg === "--dry-run") continue; // benchmark 始终为 dry-run
    else if (arg === "--help" || arg === "-h") {
      console.log("用法：tsx scripts/benchmark.ts [--dir _test/real-boards] [--out docs/benchmark.md] [--no-cache] [--only <路径子串>]");
      process.exit(0);
    } else throw new Error(`未知参数：${arg}`);
  }
  return args;
}

function findProjects(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const full = join(dir, name);
      let stat;
      try {
        stat = statSync(full);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        walk(full);
      } else if (stat.isFile() && name.toLowerCase().endsWith(".eprj3")) {
        found.push(full);
      }
    }
  };
  walk(root);
  return found.sort();
}

interface Row {
  label: string;
  path: string;
  ok: boolean;
  error?: string;
  components?: number;
  nets?: number;
  pcbComponents?: number;
  pages?: number;
  errors?: number;
  warnings?: number;
  infos?: number;
  verdict?: string;
  patches?: number;
  patchKinds?: string;
  savingCny?: number;
  extendedOrUnknown?: number;
  missingValue?: number;
  elapsedMs: number;
  inspectMs?: number;
  planMs?: number;
}

function fmtMs(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

function esc(value: unknown): string {
  return String(value ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

const args = parseArgs(process.argv.slice(2));
const root = resolve(args.dir);
const allProjects = findProjects(root);
const projects = args.only ? allProjects.filter((p) => relative(root, p).replace(/\\/g, "/").includes(args.only!)) : allProjects;
if (projects.length === 0) {
  console.error(`未找到 .eprj3 工程：${root}`);
  process.exit(1);
}

const client = new LcedaClient();
const rows: Row[] = [];
const startedAt = new Date();

for (const projectPath of projects) {
  const label = relative(root, projectPath).replace(/\\/g, "/");
  const row: Row = { label, path: projectPath, ok: false, elapsedMs: 0 };
  const t0 = Date.now();
  console.log(`[bench] 开始：${label}`);
  try {
    const inspectT0 = Date.now();
    let outcome: Awaited<ReturnType<typeof inspectProject>> | undefined;
    let lastError: unknown;
    // lceda-pro 退出瞬间偶尔会返回 SERVER_SHUTTING_DOWN，属于瞬时故障：自动重试一次。
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        outcome = await inspectProject(client, projectPath, { noCache: args.noCache });
        break;
      } catch (error) {
        lastError = error;
        const message = error instanceof Error ? error.message : String(error);
        if (attempt === 0 && /SERVER_SHUTTING_DOWN/i.test(message)) {
          console.warn(`[bench] 瞬时失败，重试：${label} → ${message}`);
          await new Promise((r) => setTimeout(r, 2000));
          continue;
        }
        throw error;
      }
    }
    if (!outcome) throw lastError instanceof Error ? lastError : new Error(String(lastError));
    const inspectMs = Date.now() - inspectT0;
    const planT0 = Date.now();
    const plan: EcoPlan = buildEcoPlan(outcome.ir, outcome.bom, outcome.run, {
      projectPath,
      includeCircuitRepair: true,
    });
    const planMs = Date.now() - planT0;
    const counts = outcome.report.summary.counts;
    const kinds = Array.from(new Set(plan.patches.map((p) => p.kind)));
    row.ok = true;
    row.components = outcome.ir.components.length;
    row.nets = outcome.ir.nets.length;
    row.pages = outcome.ir.projectMeta.schematicPages.length;
    row.pcbComponents = outcome.ir.pcb.components.length;
    row.errors = counts.error;
    row.warnings = counts.warn;
    row.infos = counts.info;
    row.verdict = outcome.report.summary.verdict;
    row.patches = plan.patches.length;
    row.patchKinds = kinds.join(", ");
    row.savingCny = outcome.bom.totals.estimatedChangeoverSaving;
    row.extendedOrUnknown = outcome.bom.totals.extendedOrUnknown;
    row.missingValue = outcome.bom.totals.missingValue;
    row.inspectMs = inspectMs;
    row.planMs = planMs;
    console.log(
      `[bench] 完成：${label} → 器件 ${row.components} / 网络 ${row.nets} / 错误 ${row.errors} / 警告 ${row.warnings} / 补丁 ${row.patches} / ${fmtMs(Date.now() - t0)}`,
    );
  } catch (error) {
    row.error = error instanceof Error ? error.message : String(error);
    console.error(`[bench] 失败：${label} → ${row.error}`);
  }
  row.elapsedMs = Date.now() - t0;
  rows.push(row);
}

const totalMs = Date.now() - startedAt.getTime();
const okRows = rows.filter((r) => r.ok);
const totalErrors = okRows.reduce((sum, r) => sum + (r.errors ?? 0), 0);
const totalWarnings = okRows.reduce((sum, r) => sum + (r.warnings ?? 0), 0);
const totalPatches = okRows.reduce((sum, r) => sum + (r.patches ?? 0), 0);
const totalSaving = okRows.reduce((sum, r) => sum + (r.savingCny ?? 0), 0);

const lines: string[] = [];
lines.push(`# 批量体检基准（scripts/benchmark.ts）`);
lines.push("");
lines.push(`- 生成时间：${new Date().toISOString()}`);
lines.push(`- 扫描目录：\`${root}\``);
lines.push(`- 工程数量：${rows.length}（成功 ${okRows.length} / 失败 ${rows.length - okRows.length}）`);
lines.push(`- 总耗时：${fmtMs(totalMs)}`);
lines.push(`- 环境：Node ${process.version} · 官方 CLI：\`${process.env.LCEDA_CLI ?? "E:/CloudDownloads/lceda-pro/lceda-pro.exe"}\``);
lines.push(`- 模式：只读体检 + BOM 审计 + ECO 计划 --dry-run（不写入任何 \`.eprj3\`，不调用 session apply）`);
lines.push("");
lines.push(`> 说明：本目录包含放入其中的真实开源工程与官方示例/故障注入/协议规则/多图页样本，均为非保密样本。把更多真实工程目录放入 \`_test/real-boards/\` 后重跑 \`npx tsx scripts/benchmark.ts\` 即可扩充基线；标注意见见文末“口径说明”。`);
lines.push("");
lines.push(`## 汇总表`);
lines.push("");
lines.push(`| 工程 | 器件数 | 网络数 | 图页 | PCB 器件 | 错误 | 警告 | 提示 | 可执行 ECO | 预计节省换料费 | 耗时 |`);
lines.push(`| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |`);
for (const r of rows) {
  if (r.ok) {
    lines.push(
      `| ${esc(r.label)} | ${r.components} | ${r.nets} | ${r.pages} | ${r.pcbComponents} | ${r.errors} | ${r.warnings} | ${r.infos} | ${r.patches} | ¥${(r.savingCny ?? 0).toFixed(2)} | ${fmtMs(r.elapsedMs)} |`,
    );
  } else {
    lines.push(`| ${esc(r.label)} | - | - | - | - | - | - | - | - | - | ${fmtMs(r.elapsedMs)} |`);
  }
}
lines.push("");
lines.push(`| 合计 | ${okRows.reduce((s, r) => s + (r.components ?? 0), 0)} | ${okRows.reduce((s, r) => s + (r.nets ?? 0), 0)} | - | ${okRows.reduce((s, r) => s + (r.pcbComponents ?? 0), 0)} | ${totalErrors} | ${totalWarnings} | ${okRows.reduce((s, r) => s + (r.infos ?? 0), 0)} | ${totalPatches} | ¥${totalSaving.toFixed(2)} | ${fmtMs(totalMs)} |`);
lines.push("");
lines.push(`## 逐工程明细`);
lines.push("");
for (const r of rows) {
  lines.push(`### ${r.label}`);
  lines.push("");
  if (!r.ok) {
    lines.push(`- 体检失败：${esc(r.error)}`);
    lines.push("");
    continue;
  }
  lines.push(`- 路径：\`${r.path}\``);
  lines.push(`- 结论：${verdictPlain(r.verdict as "pass" | "warn" | "fail")} · 错误 ${r.errors} · 警告 ${r.warnings} · 提示 ${r.infos}`);
  lines.push(`- 规模：器件 ${r.components} · 网络 ${r.nets} · 图页 ${r.pages} · PCB 器件 ${r.pcbComponents}`);
  lines.push(`- BOM：扩展库/未知库 ${r.extendedOrUnknown} · 缺参数值 ${r.missingValue} · 可平替预计省换料费 ¥${(r.savingCny ?? 0).toFixed(2)}`);
  lines.push(`- ECO dry-run 方案：${r.patches} 个补丁${r.patchKinds ? `（${esc(r.patchKinds)}）` : ""}`);
  lines.push(`- 耗时：总计 ${fmtMs(r.elapsedMs)}（体检 ${fmtMs(r.inspectMs ?? 0)}，方案 ${fmtMs(r.planMs ?? 0)}）`);
  lines.push(`- 报告（如需）：\`npx tsx src/cli/inspect.ts --project "${r.path}"\`；方案：\`npx tsx src/cli/copilot.ts --project "${r.path}" --dry-run --no-ai\``);
  lines.push("");
}
lines.push(`## 口径说明`);
lines.push("");
lines.push(`- “预计节省换料费”= 可平替为嘉立创基础库的唯一扩展物料数 × 单次换料费估算（字典 \`data/jlc-basic-parts.json\` 中 \`assumptions.smtChangeoverFeePerPart\`），仅估算 SMT 换料费，不含物料差价/税费/运费，实际以嘉立创下单页为准。`);
lines.push(`- “耗时”包含 Node 侧调用官方 CLI 打开/提取/关闭会话的全部墙钟时间；同一台机器、同一 CLI 版本下才有可比性。`);
lines.push(`- “可执行 ECO”为 buildEcoPlan 生成的补丁数（含补值、平替立创编号、补 CC 下拉/I2C 上拉等电路修复），仅计划输出，不应用到工程。`);
lines.push(`- “错误/警告”是工具规则和官方 DRC 的检查结果，不是对工程功能或质量的判定；开源工程也可能存在原理图/PCB 网表未同步、DRC 间距未清理等情况，I2C 上拉、去耦距离等启发式规则也可能把板外/模块上的设计当成缺项，需结合原理图人工复核。`);
lines.push(`- 失败工程不会中断批处理，错误原因见上方明细。`);
lines.push("");

const outPath = resolve(args.out);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, lines.join("\n"), "utf8");
console.log(`[bench] 完成，共 ${rows.length} 个工程，总耗时 ${fmtMs(totalMs)}，已写入：${outPath}`);
