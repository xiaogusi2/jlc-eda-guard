/** 体检报告：JSON 结构化数据 + 人读 Markdown。 */
import type { Finding, Severity } from "../rules/types.js";
import { formatRefs } from "../rules/util.js";
import { verdict, type RuleRunSummary } from "../rules/index.js";
import type { ProjectIR } from "../eprj3/types.js";
import type { BomAudit } from "../bom/audit.js";
import { SAFETY_GUARDRAILS } from "../core/constraints.js";
import { verdictLabel } from "./labels.js";

export interface ReportData {
  schemaVersion: 1;
  generatedAt: string;
  project: {
    name: string;
    sourcePath: string;
    uuid: string | null;
    schematicPages: string[];
    pcbName: string | null;
    componentCount: number;
    netCount: number;
    pcbComponentCount: number;
  };
  summary: {
    verdict: "pass" | "warn" | "fail";
    counts: Record<Severity, number>;
    byRule: RuleRunSummary["byRule"];
    nativeDrc: { schematicIssues: number; pcbIssues: number; pcbState: string; warnings: string[] };
  };
  findings: Finding[];
  bom: BomAudit | null;
}

export function buildReport(ir: ProjectIR, run: RuleRunSummary, bom: BomAudit | null = null): ReportData {
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    project: {
      name: ir.projectMeta.name,
      sourcePath: ir.projectMeta.sourcePath,
      uuid: ir.projectMeta.uuid,
      schematicPages: ir.projectMeta.schematicPages.map((p) => p.name),
      pcbName: ir.projectMeta.pcb?.name ?? null,
      componentCount: ir.components.length,
      netCount: ir.nets.length,
      pcbComponentCount: ir.pcb.components.length,
    },
    summary: {
      verdict: verdict(run.counts),
      counts: run.counts,
      byRule: run.byRule,
      nativeDrc: {
        schematicIssues: ir.nativeDrc.schematic.length,
        pcbIssues: ir.nativeDrc.pcb.length,
        pcbState: ir.nativeDrc.pcbState,
        warnings: ir.nativeDrc.warnings,
      },
    },
    findings: run.findings,
    bom,
  };
}

const SEVERITY_LABEL: Record<Severity, string> = { error: "错误", warn: "警告", info: "提示" };

export function reportToMarkdown(report: ReportData): string {
  const lines: string[] = [];
  lines.push(`# 工程体检报告：${report.project.name}`, "");
  lines.push(`- 源文件：\`${report.project.sourcePath}\``);
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(`- 原理图页：${report.project.schematicPages.join(" / ") || "无"}`);
  lines.push(`- PCB：${report.project.pcbName ?? "无"}`);
  lines.push(
    `- 规模：器件 ${String(report.project.componentCount)} 个 · 网络 ${String(report.project.netCount)} 个 · PCB 器件 ${String(report.project.pcbComponentCount)} 个`,
  );
  lines.push("");

  const { counts } = report.summary;
  const icon = verdictLabel(report.summary.verdict);
  lines.push(`## 结论：${icon}`, "");
  lines.push(`| 级别 | 数量 |`, `| --- | ---: |`);
  lines.push(`| 错误 | ${String(counts.error)} |`);
  lines.push(`| 警告 | ${String(counts.warn)} |`);
  lines.push(`| 提示 | ${String(counts.info)} |`);
  lines.push("");

  if (report.findings.length === 0) {
    lines.push("未发现任何问题。", "");
  } else {
    lines.push("## 问题清单", "");
    for (const severity of ["error", "warn", "info"] as const) {
      const group = report.findings.filter((f) => f.severity === severity);
      if (group.length === 0) continue;
      lines.push(`### ${SEVERITY_LABEL[severity]}（${String(group.length)}）`, "");
      lines.push("| 规则 | 对象 | 说明 |", "| --- | --- | --- |");
      for (const finding of group) {
        const refs = formatRefs(finding) || "-";
        lines.push(`| ${finding.title} | ${escapeCell(refs)} | ${escapeCell(finding.message)} |`);
      }
      lines.push("");
    }
  }

  lines.push("## 官方 DRC 摘要", "");
  const drc = report.summary.nativeDrc;
  lines.push(`- 原理图 DRC：${String(drc.schematicIssues)} 条`);
  lines.push(`- PCB DRC：${String(drc.pcbIssues)} 条（状态 ${drc.pcbState}）`);
  for (const warning of drc.warnings) lines.push(`- 提取告警：${warning}`);
  lines.push("");

  lines.push("## 规则明细", "");
  lines.push("| 规则 | 错误 | 警告 | 提示 |", "| --- | ---: | ---: | ---: |");
  for (const rule of report.summary.byRule) {
    lines.push(`| ${rule.name}（${rule.ruleId}） | ${String(rule.counts.error)} | ${String(rule.counts.warn)} | ${String(rule.counts.info)} |`);
  }
  lines.push("");
  if (report.bom) renderBomSection(lines, report.bom);
  lines.push("## 安全修改护栏（不可动项）", "");
  for (const guardrail of SAFETY_GUARDRAILS) {
    lines.push(`- **${guardrail.title}**：${guardrail.detail}`);
  }
  lines.push("");
  return lines.join("\n");
}

function renderBomSection(lines: string[], bom: BomAudit): void {
  lines.push("## BOM 审计与降本", "");
  lines.push(
    "| 指标 | 数值 |",
    "| --- | ---: |",
    `| 参与 BOM 的器件 | ${String(bom.totals.componentCount)} |`,
    `| 唯一料号 | ${String(bom.totals.uniquePartCount)} |`,
    `| 缺立创编号 | ${String(bom.totals.missingLcsc)} |`,
    `| 缺参数值 | ${String(bom.totals.missingValue)} |`,
    `| 扩展库/未知库物料 | ${String(bom.totals.extendedOrUnknown)} |`,
    `| 可平替物料（按件） | ${String(bom.totals.substitutableCount)} |`,
    `| 换料费估算口径 | ¥${bom.totals.changeoverFeePerPart.toFixed(2)}/颗唯一扩展物料/单 |`,
    `| 预计单次下单省换料费 | ¥${bom.totals.estimatedChangeoverSaving.toFixed(2)} |`,
    `| 平替物料单板成本（参考） | ¥${bom.totals.substituteMaterialCostPerBoard.toFixed(4)} |`,
  );
  lines.push("");

  const problems = bom.items.filter((item) => item.included && item.issues.length > 0);
  if (problems.length === 0) {
    lines.push("BOM 未发现缺编号 / 缺值 / 扩展库问题。", "");
  } else {
    lines.push("### BOM 问题清单", "");
    lines.push("| 位号 | 器件 | 值 | 封装 | 立创编号 | 库类型 | 问题 | 平替建议 |", "| --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const item of problems) {
      const issueText = item.issues.map((i) => BOM_ISSUE_LABEL[i]).join("、");
      const rec = item.recommendation;
      const recText = rec ? `${rec.lcsc}（${rec.description}，¥${rec.price.toFixed(4)}）` : "无兼容基础库";
      lines.push(
        `| ${item.designator} | ${escapeCell(item.name)} | ${escapeCell(item.value || "-")} | ${escapeCell(item.footprint || "-")} | ${item.supplierPart || "-"} | ${escapeCell(item.lcscClass || "未知")} | ${issueText} | ${escapeCell(recText)} |`,
      );
    }
    lines.push("");
  }

  if (bom.substitutionGroups.length > 0) {
    lines.push("### 基础库平替明细", "");
    lines.push("| 原料号 | 原器件 | 建议料号 | 建议器件 | 涉及位号 |", "| --- | --- | --- | --- | --- |");
    for (const group of bom.substitutionGroups) {
      lines.push(
        `| ${group.fromLcsc} | ${escapeCell(group.fromDescription)} | ${group.toLcsc} | ${escapeCell(group.toDescription)} | ${group.designators.join("、")} |`,
      );
    }
    lines.push("");
  }

  lines.push(`> 估算口径：${bom.assumptions.changeoverFeeNote}；${bom.assumptions.priceBasis}。`);
  lines.push(`> 字典来源：${bom.dictionary.source}（${String(bom.dictionary.partCount)} 条，更新于 ${bom.dictionary.updatedAt}）。${bom.dictionary.disclaimer}`, "");
}

const BOM_ISSUE_LABEL: Record<string, string> = {
  MISSING_LCSC: "缺立创编号",
  MISSING_VALUE: "缺参数值",
  EXTENDED_PART: "扩展库",
  UNKNOWN_CLASS: "库类型未知",
};

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\n/g, " ");
}
