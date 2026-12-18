/** 自包含单文件 HTML 报告：问题数、规则、BOM 降本、ECO 修改清单、前后截图（base64 内嵌，无外部 CDN）。 */
import { existsSync, readFileSync, statSync } from "node:fs";
import type { BomAudit } from "../bom/audit.js";
import type { EcoApplyResult, EcoPlan } from "../eco/types.js";
import type { Finding, Severity } from "../rules/types.js";
import { formatRefs } from "../rules/util.js";
import type { AgentConsultation } from "../agent/explain.js";
import type { AiResult, AiSemanticReview, AiVisionReview } from "../agent/ai.js";
import type { ReportData } from "./markdown.js";
import { SAFETY_GUARDRAILS } from "../core/constraints.js";
import { verdictLabel } from "./labels.js";

export interface AiReportData {
  semantic?: AiResult<AiSemanticReview> | null;
  vision?: AiResult<AiVisionReview> | null;
}

export interface HtmlReportInput {
  before: ReportData;
  after?: ReportData | null;
  plan?: EcoPlan | null;
  apply?: EcoApplyResult | null;
  consultation?: AgentConsultation | null;
  ai?: AiReportData | null;
  screenshots?: { before?: string | null; after?: string | null };
  generatedAt?: string;
}

const SEVERITY_LABEL: Record<Severity, string> = { error: "错误", warn: "警告", info: "提示" };
const SEVERITY_CLASS: Record<Severity, string> = { error: "sev-error", warn: "sev-warn", info: "sev-info" };

export function renderHtmlReport(input: HtmlReportInput): string {
  const { before, after } = input;
  const current = after ?? before;
  const generatedAt = input.generatedAt ?? new Date().toISOString();
  const shots = input.screenshots ?? {};
  const parts: string[] = [];

  parts.push(`<header>
  <p class="eyebrow">嘉立创 EDA 专业版 · .eprj3 审图排雷 + ECO 修复 + BOM 降本</p>
  <h1>${esc(current.project.name)} · 工程体检报告</h1>
  <p class="meta">源文件：<code>${esc(current.project.sourcePath)}</code></p>
  <p class="meta">生成时间：${esc(generatedAt)} · 原理图页：${esc(current.project.schematicPages.join(" / ") || "无")} · PCB：${esc(current.project.pcbName ?? "无")}</p>
</header>`);

  parts.push(`<section class="cards">
  ${card("当前结论", verdictText(current.summary.verdict), verdictClass(current.summary.verdict))}
  ${card("错误 / 警告 / 提示", `${current.summary.counts.error} / ${current.summary.counts.warn} / ${current.summary.counts.info}`)}
  ${card("规则问题数", String(current.findings.length))}
  ${card("BOM 预计省换料费", `¥${(current.bom?.totals.estimatedChangeoverSaving ?? 0).toFixed(2)}`, "muted")}
</section>`);

  if (input.consultation) {
    const c = input.consultation;
    parts.push(`<section>
  <h2>确定性排障结论（未调用大模型）</h2>
  ${c.question ? `<p class="question">问题：${esc(c.question)}</p>` : ""}
  <pre class="summary">${esc(c.summary)}</pre>
  ${c.causes.length === 0 ? `<p class="muted">没有匹配到相关问题。</p>` : ""}
  ${c.causes
    .map(
      (cause) => `<div class="cause">
    <p><strong>${esc(cause.title)}</strong> ${cause.autoFix.length > 0 ? job("可自动修复") : job("需人工")}</p>
    <p>${esc(cause.detail)}</p>
    ${cause.refs.length > 0 ? `<p class="refs">对象：${esc(cause.refs.join("、"))}</p>` : ""}
    ${cause.autoFix.length > 0 ? `<p class="fix">ECO 补丁：${esc(cause.autoFix.join("；"))}</p>` : ""}
    ${cause.manualAdvice ? `<p class="advice">建议：${esc(cause.manualAdvice)}</p>` : ""}
  </div>`,
    )
    .join("")}
  <p class="muted">${esc(c.note)}</p>
</section>`);
  }

  if (input.ai && (input.ai.semantic || input.ai.vision)) {
    const ai = input.ai;
    const semantic = ai.semantic;
    const vision = ai.vision;
    parts.push(`<section>
  <h2>AI 评审（OpenAI 兼容接口，可选）</h2>
  ${semantic
    ? semantic.ok
      ? `<p class="muted">语义审图模型：${esc(semantic.model)}</p>
  <pre class="summary">${esc(semantic.summary)}</pre>
  ${semantic.truncated ? `<p class="muted">⚠️ 工程简报超过 60,000 字符，已截断（省略 ${String(semantic.omittedChars ?? 0)} 字符），AI 未看到完整工程。</p>` : ""}
  ${semantic.risks
    .map(
      (risk) => `<div class="cause">
    <p><strong>${esc(risk.title)}</strong> ${job(risk.severity)} ${risk.designators.length > 0 ? `<span class="refs">对象：${esc(risk.designators.join("、"))}</span>` : ""}</p>
    <p>${esc(risk.explanation)}</p>
    <p class="advice">建议：${esc(risk.suggestion)}</p>
  </div>`,
    )
    .join("")}
  ${(semantic.notes ?? []).map((note) => `<p class="muted">${esc(note)}</p>`).join("\n  ")}
  ${semantic.parseError ? `<p class="muted">${esc(semantic.parseError)}</p>` : ""}`
      : `<p class="muted">语义审图未执行：${esc(semantic.error)}</p>`
    : ""}
  ${vision
    ? vision.ok
      ? `<p class="muted">视觉复核模型：${esc(vision.model)}${vision.degraded ? "（已降级）" : ""}</p>
  <pre class="summary">${esc(vision.summary)}</pre>
  ${vision.issues
    .map(
      (issue) => `<div class="cause">
    <p><strong>${esc(issue.location || "位置未说明")}</strong> ${job(issue.severity)}</p>
    <p>${esc(issue.description)}</p>
  </div>`,
    )
    .join("")}
  ${vision.note ? `<p class="muted">${esc(vision.note)}</p>` : ""}`
      : `<p class="muted">视觉复核未执行：${esc(vision.error)}</p>`
    : ""}
</section>`);
  }

  if (after) {
    parts.push(`<section>
  <h2>修复前后对比</h2>
  <table>
    <thead><tr><th>项目</th><th>修复前</th><th>修复后</th></tr></thead>
    <tbody>
      ${row("结论", verdictText(before.summary.verdict), verdictText(after.summary.verdict))}
      ${row("错误", String(before.summary.counts.error), String(after.summary.counts.error))}
      ${row("警告", String(before.summary.counts.warn), String(after.summary.counts.warn))}
      ${row("提示", String(before.summary.counts.info), String(after.summary.counts.info))}
      ${row("原理图 DRC", String(before.summary.nativeDrc.schematicIssues), String(after.summary.nativeDrc.schematicIssues))}
      ${row("PCB DRC", String(before.summary.nativeDrc.pcbIssues), String(after.summary.nativeDrc.pcbIssues))}
    </tbody>
  </table>
  ${ruleTable(before, after)}
  ${bomCompareTable(before.bom, after.bom)}
</section>`);
  }

  parts.push(`<section>
  <h2>问题清单（${after ? "修复后" : "当前"}）</h2>
  ${renderFindings(current.findings)}
</section>`);

  if (current.bom) {
    parts.push(`<section>
  <h2>BOM 审计与降本</h2>
  ${bomTable(current.bom)}
  ${bomSubstitutionTable(current.bom)}
  <p class="muted">估算口径：${esc(current.bom.assumptions.changeoverFeeNote)}；${esc(current.bom.assumptions.priceBasis)}。</p>
  <p class="muted">字典来源：${esc(current.bom.dictionary.source)}（${String(current.bom.dictionary.partCount)} 条，更新于 ${esc(current.bom.dictionary.updatedAt)}）。${esc(current.bom.dictionary.disclaimer)}</p>
</section>`);
  }

  if (input.plan) {
    const plan = input.plan;
    parts.push(`<section>
  <h2>ECO 修改清单</h2>
  ${plan.patches.length === 0 ? `<p class="muted">没有可自动执行的补丁。</p>` : `<table>
    <thead><tr><th>#</th><th>类型</th><th>对象</th><th>说明</th><th>结果</th></tr></thead>
    <tbody>${plan.patches
      .map((p, i) => {
        const result = input.apply?.results.find((r) => r.id === p.id);
        const resultText = result ? (result.ok ? "✅ 已执行" : `❌ ${esc(result.message)}`) : "（未执行）";
        return `<tr><td>${String(i + 1)}</td><td><code>${esc(p.kind)}</code></td><td>${esc(p.target)}</td><td>${esc(p.detail)}</td><td>${resultText}</td></tr>`;
      })
      .join("")}</tbody>
  </table>`}
  ${(plan.notes ?? []).map((note) => `<p class="muted">• ${esc(note)}</p>`).join("\n  ")}
  ${(plan.suggestions ?? []).length > 0 ? `<h3>建议值（未自动写入）</h3><ul>${(plan.suggestions ?? []).map((s) => `<li><code>${esc(s.designator)}</code> 建议值 <b>${esc(s.value)}</b>：${esc(s.reason)}</li>`).join("")}</ul>` : ""}
</section>`);
  }

  if (shots.before || shots.after) {
    parts.push(`<section>
  <h2>原理图截图</h2>
  <div class="shots">
    ${shots.before ? `<figure>${imgTag(shots.before, "修改前")}<figcaption>修改前：<code>${esc(shots.before)}</code></figcaption></figure>` : ""}
    ${shots.after ? `<figure>${imgTag(shots.after, "修改后")}<figcaption>修改后：<code>${esc(shots.after)}</code></figcaption></figure>` : ""}
  </div>
</section>`);
  }

  parts.push(`<section>
  <h2>备份、同步与回滚</h2>
  ${input.apply?.snapshot ? `<p>修改前备份：<code>${esc(input.apply.snapshot.backupDir)}</code>（${String(input.apply.snapshot.files)} 个文件）</p>` : ""}
  ${input.apply?.pcbSync ? `<p>PCB 同步：${input.apply.pcbSync.attempted ? (input.apply.pcbSync.ok ? "✅ " : "⚠️ ") : "⚠️ "}${esc(input.apply.pcbSync.message)}</p>` : ""}
  ${input.apply?.snapshot ? `<p>回滚：先删除工程目录，再把备份目录复制回原路径。</p>` : ""}
</section>`);

  parts.push(`<section>
  <h2>安全修改护栏（不可动项）</h2>
  <ul>
    ${SAFETY_GUARDRAILS.map((g) => `<li><b>${esc(g.title)}</b>：${esc(g.detail)}</li>`).join("\n    ")}
  </ul>
  <p class="muted">本报告由 jlc-eda-guard 确定性引擎生成；所有 API 调用均经过本机 lceda-pro CLI，未猜测接口。</p>
</section>`);

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(current.project.name)} · 工程体检报告</title>
<style>${STYLE}</style>
</head>
<body>
<main>${parts.join("\n")}</main>
</body>
</html>`;
}

const STYLE = `
:root{color-scheme:light dark;--bg:#f4f6fb;--card:#fff;--text:#1b2333;--muted:#6a7486;--border:#dfe4ee;--accent:#2f6bff;--err:#d93025;--warn:#c47d00;--info:#2f6bff;--ok:#0f8a4b}
@media (prefers-color-scheme:dark){:root{--bg:#11151d;--card:#1a202b;--text:#e8ecf3;--muted:#9aa4b5;--border:#2c3444}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.6 "Segoe UI","Microsoft YaHei",system-ui,sans-serif}
main{max-width:1180px;margin:0 auto;padding:28px 20px 60px}
header{padding:8px 0 6px}
.eyebrow{margin:0;color:var(--accent);font-size:12.5px;letter-spacing:.06em;text-transform:uppercase}
h1{font-size:26px;margin:8px 0 10px}
h2{font-size:18px;margin:0 0 12px}
.meta{color:var(--muted);margin:2px 0;font-size:13px;word-break:break-all}
section{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:18px 20px;margin:16px 0;box-shadow:0 1px 2px rgba(0,0,0,.04)}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;background:transparent;border:none;box-shadow:none;padding:0}
.card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:14px 16px}
.card span{display:block;color:var(--muted);font-size:12.5px;margin-bottom:6px}
.card strong{font-size:22px;line-height:1.2}
.card strong.ok{color:var(--ok)}.card strong.err{color:var(--err)}.card strong.warn{color:var(--warn)}.card strong.muted{color:var(--muted)}
table{width:100%;border-collapse:collapse;font-size:13.5px;margin:10px 0 4px}
th,td{border-bottom:1px solid var(--border);padding:8px 9px;text-align:left;vertical-align:top}
th{color:var(--muted);font-weight:600;background:color-mix(in srgb,var(--border) 30%,transparent)}
code{font-family:"Cascadia Code",Consolas,monospace;font-size:12.5px;background:color-mix(in srgb,var(--border) 35%,transparent);padding:1px 5px;border-radius:4px;word-break:break-all}
.sev-error{color:var(--err);font-weight:700}.sev-warn{color:var(--warn);font-weight:700}.sev-info{color:var(--info);font-weight:700}
.badge{display:inline-block;border-radius:999px;padding:1px 9px;font-size:12px;font-weight:700;border:1px solid currentColor}
.badge.ok{color:var(--ok)}.badge.err{color:var(--err)}.badge.warn{color:var(--warn)}
.auto{color:var(--ok);border:1px solid var(--ok);border-radius:999px;padding:1px 8px;font-size:11.5px;margin-left:6px}
.manual{color:var(--muted);border:1px solid var(--muted);border-radius:999px;padding:1px 8px;font-size:11.5px;margin-left:6px}
.cause{border-left:3px solid var(--accent);padding:6px 0 6px 12px;margin:10px 0}
.cause p{margin:3px 0}
.refs,.advice,.muted{color:var(--muted);font-size:13px}
.question{font-weight:700}
pre.summary{white-space:pre-wrap;background:color-mix(in srgb,var(--border) 28%,transparent);border-radius:8px;padding:10px 12px;font:13px/1.6 "Segoe UI","Microsoft YaHei",sans-serif}
.shots{display:grid;grid-template-columns:repeat(auto-fit,minmax(360px,1fr));gap:14px}
figure{margin:0}figure img{max-width:100%;height:auto;border:1px solid var(--border);border-radius:8px;display:block}
figcaption{color:var(--muted);font-size:12px;margin-top:6px;word-break:break-all}
@media print{body{background:#fff}section{break-inside:avoid;box-shadow:none}}
`;

function esc(text: string): string {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function verdictText(verdict: ReportData["summary"]["verdict"]): string {
  return verdictLabel(verdict);
}
function verdictClass(verdict: ReportData["summary"]["verdict"]): "ok" | "err" | "warn" {
  return verdict === "pass" ? "ok" : verdict === "fail" ? "err" : "warn";
}
function card(label: string, value: string, cls = ""): string {
  return `<div class="card"><span>${esc(label)}</span><strong class="${cls}">${esc(value)}</strong></div>`;
}
function job(text: string): string {
  return `<span class="${text === "可自动修复" ? "auto" : "manual"}">${esc(text)}</span>`;
}
function row(a: string, b: string, c: string): string {
  return `<tr><td>${esc(a)}</td><td>${esc(b)}</td><td>${esc(c)}</td></tr>`;
}

function ruleTable(before: ReportData, after: ReportData): string {
  const rules = new Map<string, { name: string; before: [number, number]; after: [number, number] }>();
  for (const r of before.summary.byRule)
    rules.set(r.ruleId, { name: r.name, before: [r.counts.error, r.counts.warn], after: [0, 0] });
  for (const r of after.summary.byRule) {
    const e = rules.get(r.ruleId) ?? { name: r.name, before: [0, 0] as [number, number], after: [0, 0] as [number, number] };
    e.after = [r.counts.error, r.counts.warn];
    rules.set(r.ruleId, e);
  }
  return `<table><thead><tr><th>规则</th><th>修复前（错/警）</th><th>修复后（错/警）</th></tr></thead><tbody>${[
    ...rules.values(),
  ]
    .map((r) => `<tr><td>${esc(r.name)}</td><td>${String(r.before[0])} / ${String(r.before[1])}</td><td>${String(r.after[0])} / ${String(r.after[1])}</td></tr>`)
    .join("")}</tbody></table>`;
}

function bomCompareTable(before: BomAudit | null, after: BomAudit | null): string {
  if (!before) return "";
  const cell = (v: number | undefined) => (v === undefined ? "-" : String(v));
  return `<table><thead><tr><th>BOM 指标</th><th>修复前</th><th>修复后</th></tr></thead><tbody>
    <tr><td>缺立创编号</td><td>${String(before.totals.missingLcsc)}</td><td>${cell(after?.totals.missingLcsc)}</td></tr>
    <tr><td>缺参数值</td><td>${String(before.totals.missingValue)}</td><td>${cell(after?.totals.missingValue)}</td></tr>
    <tr><td>扩展库/未知库</td><td>${String(before.totals.extendedOrUnknown)}</td><td>${cell(after?.totals.extendedOrUnknown)}</td></tr>
    <tr><td>预计单次下单省换料费</td><td>¥${before.totals.estimatedChangeoverSaving.toFixed(2)}</td><td>¥${(after?.totals.estimatedChangeoverSaving ?? 0).toFixed(2)}</td></tr>
  </tbody></table>`;
}

function renderFindings(findings: Finding[]): string {
  if (findings.length === 0) return `<p class="muted">未发现任何问题。</p>`;
  return (["error", "warn", "info"] as const)
    .map((sev) => {
      const group = findings.filter((f) => f.severity === sev);
      if (group.length === 0) return "";
      return `<h3 style="font-size:14.5px;margin:14px 0 4px"><span class="${SEVERITY_CLASS[sev]}">${SEVERITY_LABEL[sev]}</span>（${String(group.length)}）</h3>
      <table><thead><tr><th>规则</th><th>对象</th><th>说明</th></tr></thead><tbody>${group
        .map(
          (f) =>
            `<tr><td>${esc(f.title)}</td><td>${esc(formatRefs(f) || "-")}</td><td>${esc(f.message)}</td></tr>`,
        )
        .join("")}</tbody></table>`;
    })
    .join("");
}

function bomTable(bom: BomAudit): string {
  const t = bom.totals;
  return `<table><tbody>
    <tr><th>参与 BOM 的器件</th><td>${String(t.componentCount)}</td><th>唯一料号</th><td>${String(t.uniquePartCount)}</td></tr>
    <tr><th>缺立创编号</th><td>${String(t.missingLcsc)}</td><th>缺参数值</th><td>${String(t.missingValue)}</td></tr>
    <tr><th>扩展库/未知库</th><td>${String(t.extendedOrUnknown)}</td><th>可平替（按件）</th><td>${String(t.substitutableCount)}</td></tr>
    <tr><th>换料费口径</th><td>¥${t.changeoverFeePerPart.toFixed(2)}/颗唯一扩展物料/单</td><th>预计单次下单省换料费</th><td><strong>¥${t.estimatedChangeoverSaving.toFixed(2)}</strong></td></tr>
    <tr><th>平替物料单板成本（参考）</th><td>¥${t.substituteMaterialCostPerBoard.toFixed(4)}</td><th></th><td></td></tr>
  </tbody></table>`;
}

const BOM_ISSUE_LABEL: Record<string, string> = {
  MISSING_LCSC: "缺立创编号",
  MISSING_VALUE: "缺参数值",
  EXTENDED_PART: "扩展库",
  UNKNOWN_CLASS: "库类型未知",
};

function bomSubstitutionTable(bom: BomAudit): string {
  const problems = bom.items.filter((i) => i.included && i.issues.length > 0);
  const issuesHtml =
    problems.length === 0
      ? `<p class="muted">BOM 未发现缺编号 / 缺值 / 扩展库问题。</p>`
      : `<h3 style="font-size:14.5px;margin:14px 0 4px">BOM 问题与平替建议</h3>
  <table><thead><tr><th>位号</th><th>器件</th><th>值</th><th>封装</th><th>立创编号</th><th>库类型</th><th>问题</th><th>平替建议</th></tr></thead><tbody>
  ${problems
    .map((item) => {
      const rec = item.recommendation;
      const recText = rec
        ? `${rec.lcsc}（${rec.description}，¥${rec.price.toFixed(4)}）`
        : "无兼容基础库";
      return `<tr><td>${esc(item.designator)}</td><td>${esc(item.name)}</td><td>${esc(item.value || "-")}</td><td>${esc(item.footprint || "-")}</td><td>${esc(item.supplierPart || "-")}</td><td>${esc(item.lcscClass || "未知")}</td><td>${esc(item.issues.map((i) => BOM_ISSUE_LABEL[i] ?? i).join("、"))}</td><td>${esc(recText)}</td></tr>`;
    })
    .join("")}</tbody></table>`;

  const groupsHtml =
    bom.substitutionGroups.length === 0
      ? ""
      : `<h3 style="font-size:14.5px;margin:14px 0 4px">基础库平替明细</h3>
  <table><thead><tr><th>原料号</th><th>原器件</th><th>建议料号</th><th>建议器件</th><th>涉及位号</th></tr></thead><tbody>
  ${bom.substitutionGroups
    .map(
      (g) =>
        `<tr><td>${esc(g.fromLcsc)}</td><td>${esc(g.fromDescription)}</td><td>${esc(g.toLcsc)}</td><td>${esc(g.toDescription)}</td><td>${esc(g.designators.join("、"))}</td></tr>`,
    )
    .join("")}</tbody></table>`;
  return issuesHtml + groupsHtml;
}

function imgTag(filePath: string, alt: string): string {
  try {
    if (!existsSync(filePath) || statSync(filePath).size > 20 * 1024 * 1024) {
      return `<span class="muted">（截图不可用：${esc(filePath)}）</span>`;
    }
    const b64 = readFileSync(filePath).toString("base64");
    const mime = filePath.toLowerCase().endsWith(".jpg") || filePath.toLowerCase().endsWith(".jpeg") ? "image/jpeg" : "image/png";
    return `<img alt="${esc(alt)}" src="data:${mime};base64,${b64}">`;
  } catch {
    return `<span class="muted">（截图读取失败：${esc(filePath)}）</span>`;
  }
}
