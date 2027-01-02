/**
 * 一键 AI 多模型验证与归档脚本。
 *
 * 用法（单模型，直接用 .env / shell 里的 AI_BASE_URL / AI_API_KEY / AI_MODEL）：
 *   npm run ai:matrix -- --project "_test/protocol-fixture/示例工程_快速入门.eprj3" --label "deepseek-chat"
 *
 * 用法（多模型批量，JSON 列表里每个模型用自己的 baseUrl/model/apiKeyEnv）：
 *   npm run ai:matrix -- --models data/ai-models.json
 *   （格式见 data/ai-models.example.json）
 *
 * 流程：对每个模型调用 `copilot --ai-check`（只读：不修改工程，自动化测试/语义审图/视觉复核 + report.html），
 * 读取生成的 ai-review.json / ai-vision.json，把真实结果追加进 data/ai-matrix/records.json，
 * 并重建 docs/compat.md 多模型兼容验证矩阵。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDotEnv } from "../src/agent/dotenv.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

interface ModelEntry {
  label: string;
  baseUrl: string;
  model: string;
  apiKeyEnv?: string;
  apiKey?: string;
  note?: string;
}

interface AiResultLike {
  ok?: boolean;
  model?: string;
  summary?: string;
  risks?: unknown[];
  issues?: unknown[];
  degraded?: boolean;
  parseError?: string;
  error?: string;
  note?: string;
}

interface MatrixRecord {
  label: string;
  baseUrl: string;
  model: string;
  runAt: string;
  durationSec: number;
  exitCode: number;
  status: "passed" | "partial" | "failed";
  semantic: { ok: boolean; model: string; summary: string; riskCount: number; parseError: string; error: string };
  vision: { ok: boolean; model: string; summary: string; issueCount: number; degraded: boolean; note: string; error: string };
  archive: string;
  html: string;
  log: string;
  project: string;
  note: string;
}

function parseArgs(argv: string[]): { project: string; label: string; models: string; records: string; compat: string; note: string; help: boolean; publish: boolean; renderOnly: boolean } {
  const out = {
    project: "_test/protocol-fixture/示例工程_快速入门.eprj3",
    label: "",
    models: "",
    records: "data/ai-matrix/records.json",
    compat: "docs/compat.md",
    note: "",
    help: false,
    publish: false,
    renderOnly: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    switch (argv[i]) {
      case "--project":
        out.project = argv[++i] ?? "";
        break;
      case "--label":
        out.label = argv[++i] ?? "";
        break;
      case "--models":
        out.models = argv[++i] ?? "";
        break;
      case "--records":
        out.records = argv[++i] ?? out.records;
        break;
      case "--compat":
        out.compat = argv[++i] ?? out.compat;
        break;
      case "--note":
        out.note = argv[++i] ?? "";
        break;
      case "--help":
      case "-h":
        out.help = true;
        break;
      case "--publish":
        out.publish = true;
        break;
      case "--render-only":
        out.renderOnly = true;
        break;
      default:
        break;
    }
  }
  return out;
}

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "model";
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** 把仓库内路径转成相对仓库根目录的 POSIX 路径，供归档记录/文档展示。 */
function repoRelative(target: string): string {
  return relative(REPO_ROOT, resolve(REPO_ROOT, target)).replace(/\\/g, "/");
}

/** docs/compat.md 在 docs/ 目录下，证据链接必须相对 docs/ 计算。 */
function docLink(target: string): string {
  return relative(resolve(REPO_ROOT, "docs"), resolve(REPO_ROOT, target)).replace(/\\/g, "/");
}

/** 从证据文本中移除本机仓库/用户主目录的绝对路径，避免提交时泄露用户名。 */
function sanitizeEvidence(text: string): string {
  const repoWin = REPO_ROOT;
  const repoWinSlash = `${REPO_ROOT}\\`;
  const repoPosix = `${REPO_ROOT.replace(/\\/g, "/")}/`;
  const homeWin = homedir();
  const homeWinSlash = `${homedir()}\\`;
  const homePosix = `${homedir().replace(/\\/g, "/")}/`;
  let out = text;
  for (const variant of [repoWinSlash, repoWin, repoPosix, homeWinSlash, homeWin, homePosix]) {
    if (!variant) continue;
    out = out.split(variant).join("");
    const escaped = variant.replace(/\\/g, "\\\\");
    out = out.split(escaped).join("");
  }
  return out;
}

/** 把一次运行的最小证据复制到可提交的 docs/ai-matrix/<label>/（并清理绝对路径）。 */
function publishEvidence(label: string, sourceDir: string): { archive: string; html: string } {
  const folder = `docs/ai-matrix/${slug(label)}`;
  const destDir = resolve(REPO_ROOT, folder);
  mkdirSync(destDir, { recursive: true });
  for (const name of ["ai-review.json", "ai-vision.json", "report.html"]) {
    const source = join(sourceDir, name);
    if (existsSync(source)) writeFileSync(join(destDir, name), sanitizeEvidence(readFileSync(source, "utf8")), "utf8");
  }
  const html = join(destDir, "report.html");
  return { archive: folder, html: existsSync(html) ? `${folder}/report.html` : "" };
}

/** 解析某条记录当前应展示的证据路径：优先已发布的 docs/ai-matrix 证据，否则回退到仓库相对路径。 */
function evidenceOf(record: MatrixRecord): { archive: string; html: string; target: string } {
  const publishedFolder = `docs/ai-matrix/${slug(record.label)}`;
  const publishedHtml = join(REPO_ROOT, publishedFolder, "report.html");
  if (existsSync(publishedHtml)) {
    return { archive: publishedFolder, html: `${publishedFolder}/report.html`, target: `${publishedFolder}/report.html` };
  }
  const archive = repoRelative(record.archive);
  const html = record.html ? repoRelative(record.html) : "";
  return { archive, html, target: html || archive };
}

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

function entriesFromModels(file: string): ModelEntry[] {
  const raw = readJson<unknown>(resolve(REPO_ROOT, file));
  if (!Array.isArray(raw)) throw new Error(`模型矩阵文件不是 JSON 数组：${file}`);
  return raw.map((item, index) => {
    const r = item as Record<string, unknown>;
    if (!r["model"]) throw new Error(`模型矩阵第 ${String(index + 1)} 项缺少 model`);
    const baseUrl = String(r["baseUrl"] ?? "https://api.openai.com/v1");
    const model = String(r["model"]);
    const apiKeyEnv = r["apiKeyEnv"] ? String(r["apiKeyEnv"]) : undefined;
    const apiKey = r["apiKey"] ? String(r["apiKey"]) : undefined;
    return {
      label: String(r["label"] ?? model),
      baseUrl,
      model,
      ...(apiKeyEnv ? { apiKeyEnv } : {}),
      ...(apiKey ? { apiKey } : {}),
      ...(r["note"] ? { note: String(r["note"]) } : {}),
    };
  });
}

function summarizeSemantic(label: string, file: string): MatrixRecord["semantic"] {
  const result = readJson<AiResultLike>(file);
  if (!result) return { ok: false, model: label, summary: "", riskCount: 0, parseError: "", error: "未生成 ai-review.json" };
  return {
    ok: result.ok === true,
    model: result.model ?? label,
    summary: result.summary ?? "",
    riskCount: Array.isArray(result.risks) ? result.risks.length : 0,
    parseError: result.parseError ?? "",
    error: result.error ?? "",
  };
}

function summarizeVision(label: string, file: string): MatrixRecord["vision"] {
  const result = readJson<AiResultLike>(file);
  if (!result) return { ok: false, model: label, summary: "", issueCount: 0, degraded: false, note: "", error: "未生成 ai-vision.json（截图失败或未启用）" };
  return {
    ok: result.ok === true,
    model: result.model ?? label,
    summary: result.summary ?? "",
    issueCount: Array.isArray(result.issues) ? result.issues.length : 0,
    degraded: result.degraded === true,
    note: result.note ?? "",
    error: result.error ?? "",
  };
}

function statusOf(semantic: MatrixRecord["semantic"], vision: MatrixRecord["vision"], exitCode: number): MatrixRecord["status"] {
  if (exitCode !== 0) return "failed";
  if (semantic.ok && vision.ok) return "passed";
  if (semantic.ok || vision.ok) return "partial";
  return "failed";
}

function mdCell(text: string, max = 60): string {
  const clean = text.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean || "-";
}

function renderCompat(records: MatrixRecord[], generatedAt: string): string {
  const sorted = [...records].sort((a, b) => a.runAt.localeCompare(b.runAt));
  const passed = sorted.filter((r) => r.status === "passed").length;
  const partial = sorted.filter((r) => r.status === "partial").length;
  const failed = sorted.filter((r) => r.status === "failed").length;
  const lines: string[] = [];
  lines.push("# 多模型兼容性验证矩阵（AI 评审可选能力）");
  lines.push("");
  lines.push(`- 生成时间：${generatedAt}`);
  lines.push(`- 记录数：${String(sorted.length)}（全部通过 ${String(passed)} / 部分通过 ${String(partial)} / 失败 ${String(failed)}）`);
  lines.push("- 测试入口：`npx tsx scripts/ai-matrix.ts`（对每个模型运行 `copilot --ai-check`，只读、不修改工程）");
  lines.push("- 归档：`data/ai-matrix/records.json`（机器可读）+ `data/tmp/ai-matrix/<label>/`（本地运行产物）；加 `--publish` 时另存可提交证据到 `docs/ai-matrix/<label>/`（ai-review.json / ai-vision.json / report.html）");
  lines.push("");
  lines.push("> 说明：这里只登记**真实跑过**的模型记录，不把未实测的型号写成通过。本地 mock 仅用于验证链路，已明确标注，不代表任何真实模型兼容性。核心确定性能力（规则 / BOM / ECO / 报告）不依赖任何 AI，未配置密钥时自动走纯本地模式。");
  lines.push("");
  if (sorted.length > 0) {
    lines.push("## 真实运行记录");
    lines.push("");
    lines.push("| 模型标签 | 接口 Host | 模型 | 语义审图 | 视觉复核 | 结论 | 耗时 | 证据 |");
    lines.push("| --- | --- | --- | --- | --- | --- | ---: | --- |");
    for (const r of sorted) {
      const sem = r.semantic.ok ? `✅ ${String(r.semantic.riskCount)} 条风险` : `❌ ${mdCell(r.semantic.error || "失败")}`;
      const vis = r.vision.ok
        ? r.vision.degraded
          ? `⚠️ 降级：${mdCell(r.vision.note || r.vision.summary)}`
          : `✅ ${String(r.vision.issueCount)} 条版面问题`
        : `❌ ${mdCell(r.vision.error || "失败")}`;
      const label = r.note ? `${r.label}（${r.note}）` : r.label;
      const evidence = evidenceOf(r);
      const evidenceTarget = evidence.target;
      const evidenceLabel = evidence.html ? "report.html" : mdCell(evidence.archive, 40);
      lines.push(
        `| ${mdCell(label)} | ${mdCell(r.baseUrl, 40)} | ${mdCell(r.model, 32)} | ${sem} | ${vis} | ${r.status} | ${r.durationSec.toFixed(1)} s | [${evidenceLabel}](${docLink(evidenceTarget)}) |`,
      );
    }
    lines.push("");
    lines.push("## 逐模型证据摘要");
    lines.push("");
    for (const r of sorted) {
      lines.push(`### ${r.label}`);
      lines.push("");
      lines.push(`- 运行时间：${r.runAt} · 耗时 ${r.durationSec.toFixed(1)} s · 进程退出码 ${String(r.exitCode)}`);
      lines.push(`- 接口：\`${r.baseUrl}\` · 模型：\`${r.model}\``);
      lines.push(`- 语义审图：${r.semantic.ok ? `通过，summary = ${mdCell(r.semantic.summary, 160)}${r.semantic.parseError ? `（${r.semantic.parseError}）` : ""}` : `失败：${mdCell(r.semantic.error, 200)}`}`);
      lines.push(`- 视觉复核：${r.vision.ok ? `通过${r.vision.degraded ? "（降级）" : ""}，summary = ${mdCell(r.vision.summary, 160)}` : `失败：${mdCell(r.vision.error, 200)}`}`);
      if (r.note) lines.push(`- 备注：${r.note}`);
      const evidence = evidenceOf(r);
      lines.push(`- 证据目录：\`${evidence.archive}\` · report.html：${evidence.html ? `\`${evidence.html}\`` : "（未生成）"}`);
      lines.push("");
    }
  } else {
    lines.push("## 真实运行记录");
    lines.push("");
    lines.push("尚无真实模型运行记录（当前环境未配置 AI_API_KEY，或尚未运行 `npm run ai:matrix`）。");
    lines.push("");
  }
  lines.push("## 如何补测（拿到不同模型的真实记录）");
  lines.push("");
  lines.push("单模型（推荐先手工填 `.env`：`AI_BASE_URL` / `AI_API_KEY` / `AI_MODEL`，参考 `.env.example`）：");
  lines.push("");
  lines.push("```powershell");
  lines.push("npm run ai:matrix -- --project \"_test/protocol-fixture/示例工程_快速入门.eprj3\" --label \"qwen3-vl-plus\" --publish");
  lines.push("```");
  lines.push("");
  lines.push("加 `--publish` 会把 `ai-review.json` / `ai-vision.json` / `report.html` 复制到 `docs/ai-matrix/<label>/`，供评委直接打开；提交前请确认报告里不含敏感工程数据。");
  lines.push("");
  lines.push("多模型批量（每个模型用自己的密钥环境变量，示例见 `data/ai-models.example.json`）：");
  lines.push("");
  lines.push("```powershell");
  lines.push("Copy-Item data/ai-models.example.json data/ai-models.json  # 填入密钥或环境变量名后：");
  lines.push("npm run ai:matrix -- --models data/ai-models.json");
  lines.push("```");
  lines.push("");
  lines.push("## 建议补测的候选（**未实测**，仅作清单）");
  lines.push("");
  lines.push("| 厂商/网关 | 示例 AI_BASE_URL | 示例模型 | 状态 |");
  lines.push("| --- | --- | --- | --- |");
  lines.push("| DeepSeek | https://api.deepseek.com | deepseek-chat | 待实测（文本；视觉需换多模态模型） |");
  lines.push("| 阿里云百炼 | https://dashscope.aliyuncs.com/compatible-mode/v1 | qwen3-vl-plus | qwen3-vl-plus（多模态） | 已实测 |");
  lines.push("| 智谱 | https://open.bigmodel.cn/api/paas/v4 | glm-4-plus / glm-4v-plus | 待实测 |");
  lines.push("| OpenAI | https://api.openai.com/v1 | gpt-4o-mini | 待实测 |");
  lines.push("| 任意 OpenAI 兼容网关/本地模型 | 按网关地址 | 按模型名 | 待实测 |");
  lines.push("");
  lines.push("## 结论口径与已知限制");
  lines.push("");
  lines.push("- “通过”= `copilot --ai-check` 退出码 0 且 ai-review.json（语义审图）与 ai-vision.json（视觉复核）均 `ok:true`；视觉复核失败（例如模型不支持图片）时为“部分通过”并在报告注明降级。");
  lines.push("- 本脚本覆盖：OpenAI 兼容 `/chat/completions` 文本调用与 `image_url` 多模态调用；**不覆盖**交互式 Tool Calling（需人工运行 `npm run copilot -- --project <...> --interactive` 验证，记录未纳入本矩阵）。");
  lines.push("- 模型输出为概率性结果，仅作确定性规则之外的补充提示，不构成设计正确性保证；硬规则/官方 DRC/复检结果始终是主判据。");
  lines.push("- 密钥仅从本地环境变量/`.env` 读取，不写入归档文件与 docs；归档只记录接口 host 与模型名。");
  lines.push("");
  return lines.join("\n");
}

function main(): void {
  const loaded = loadDotEnv(resolve(REPO_ROOT, ".env"));
  if (loaded.length > 0) process.stdout.write(`[ai-matrix] 已加载 .env（${loaded.join(", ")}）\n`);
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(
      [
        "用法：npx tsx scripts/ai-matrix.ts [--project <工程.eprj3>] [--label <标签>] [--models <文件>] [--records <file>] [--compat <md>] [--note <备注>] [--publish] [--render-only]",
        "  不传 --models 时使用环境变量 AI_BASE_URL / AI_API_KEY / AI_MODEL（或 .env）跑单个模型。",
        "  --publish 额外把清理过绝对路径的最小证据（ai-review.json / ai-vision.json / report.html）发布到 docs/ai-matrix/<label>/。",
        "  --render-only 不调用模型，只用已有 records.json 重新渲染 docs/compat.md（可配合 --publish 补发证据）。",
        "--ai-check 只读，不会修改工程。",
      ].join("\n") + "\n",
    );
    return;
  }
  const recordsPath = resolve(REPO_ROOT, args.records);
  const compatPath = resolve(REPO_ROOT, args.compat);
  mkdirSync(dirname(recordsPath), { recursive: true });
  mkdirSync(dirname(compatPath), { recursive: true });
  if (args.renderOnly) {
    const existingRecords = readJson<MatrixRecord[]>(recordsPath) ?? [];
    if (args.publish) {
      for (const record of existingRecords) {
        const direct = resolve(REPO_ROOT, record.archive);
        const localFallback = resolve(REPO_ROOT, "data/tmp/ai-matrix", slug(record.label));
        const sourceDir = existsSync(join(direct, "report.html")) ? direct : localFallback;
        if (existsSync(sourceDir)) {
          const published = publishEvidence(record.label, sourceDir);
          process.stdout.write(`[ai-matrix] 已发布证据「${record.label}」→ ${published.archive}\n`);
        }
      }
    }
    writeFileSync(compatPath, renderCompat(existingRecords, new Date().toISOString()), "utf8");
    process.stdout.write(`[ai-matrix] 已重新渲染兼容矩阵：${compatPath}（记录 ${String(existingRecords.length)} 条）\n`);
    return;
  }
  const projectPath = resolve(REPO_ROOT, args.project);
  if (!existsSync(projectPath)) throw new Error(`工程不存在：${projectPath}`);

  const entries: ModelEntry[] = args.models
    ? entriesFromModels(args.models)
    : [
        {
          label: args.label || process.env.AI_MODEL || "current-model",
          baseUrl: process.env.AI_BASE_URL || "https://api.openai.com/v1",
          model: process.env.AI_MODEL || "gpt-4o-mini",
          apiKey: process.env.AI_API_KEY ?? "",
        },
      ];

  const existing = readJson<MatrixRecord[]>(recordsPath) ?? [];
  const records = new Map(existing.map((r) => [r.label, r]));

  for (const entry of entries) {
    const key = entry.apiKey ?? (entry.apiKeyEnv ? process.env[entry.apiKeyEnv] ?? "" : process.env.AI_API_KEY ?? "");
    const label = entry.label;
    if (!key.trim()) {
      process.stdout.write(`[ai-matrix] 跳过「${label}」：未配置密钥（${entry.apiKeyEnv ?? "AI_API_KEY"}）\n`);
      continue;
    }
    const archiveDir = resolve(REPO_ROOT, "data/tmp/ai-matrix", slug(label));
    mkdirSync(archiveDir, { recursive: true });
    const logPath = join(archiveDir, "run.log");
    process.stdout.write(`[ai-matrix] 运行「${label}」（${hostOf(entry.baseUrl)} · ${entry.model}）…\n`);
    const started = Date.now();
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        resolve(REPO_ROOT, "src/cli/copilot.ts"),
        "--project",
        projectPath,
        "--ai-check",
        "--no-cache",
        "--out-dir",
        archiveDir,
      ],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        timeout: 300_000,
        env: { ...process.env, AI_BASE_URL: entry.baseUrl, AI_API_KEY: key, AI_MODEL: entry.model },
      },
    );
    const durationSec = (Date.now() - started) / 1000;
    const log = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
    writeFileSync(logPath, log, "utf8");
    const exitCode = result.status ?? -1;
    const semantic = summarizeSemantic(entry.model, join(archiveDir, "ai-review.json"));
    const vision = summarizeVision(entry.model, join(archiveDir, "ai-vision.json"));
    const published = args.publish ? publishEvidence(label, archiveDir) : null;
    const record: MatrixRecord = {
      label,
      baseUrl: entry.baseUrl,
      model: entry.model,
      runAt: new Date().toISOString(),
      durationSec,
      exitCode,
      status: statusOf(semantic, vision, exitCode),
      semantic,
      vision,
      archive: published ? published.archive : repoRelative(archiveDir),
      html: published ? published.html : existsSync(join(archiveDir, "report.html")) ? repoRelative(join(archiveDir, "report.html")) : "",
      log: repoRelative(logPath),
      project: repoRelative(projectPath),
      note: args.note || entry.note || "",
    };
    records.set(label, record);
    writeFileSync(recordsPath, JSON.stringify([...records.values()].sort((a, b) => a.runAt.localeCompare(b.runAt)), null, 2), "utf8");
    writeFileSync(
      compatPath,
      renderCompat([...records.values()], new Date().toISOString()),
      "utf8",
    );
    process.stdout.write(
      `[ai-matrix] 「${label}」完成：${record.status}（语义 ${semantic.ok ? "ok" : "fail"}，视觉 ${vision.ok ? "ok" : "fail"}，耗时 ${durationSec.toFixed(1)} s，退出码 ${String(exitCode)}）\n`,
    );
    if (exitCode !== 0) process.stdout.write(`[ai-matrix] 失败日志尾部：${log.trim().split(/\r?\n/).slice(-3).join(" | ")}\n`);
  }

  if (!existsSync(compatPath)) writeFileSync(compatPath, renderCompat([...records.values()], new Date().toISOString()), "utf8");
  process.stdout.write(`[ai-matrix] 记录：${recordsPath}\n[ai-matrix] 兼容矩阵：${compatPath}\n`);
}

main();
