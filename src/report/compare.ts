/** 修复前后对比报告：问题数、规则明细、BOM 降本、补丁执行证据、截图路径。 */
import { dirname } from "node:path";
import type { EcoApplyResult, EcoPlan } from "../eco/types.js";
import type { ReportData } from "./markdown.js";
import { verdictLabel } from "./labels.js";

export function buildComparison(
  before: ReportData,
  after: ReportData,
  plan: EcoPlan,
  apply: EcoApplyResult,
): string {
  const lines: string[] = [];
  lines.push(`# ECO 修复对比报告：${before.project.name}`, "");
  lines.push(`- 工程：\`${before.project.sourcePath}\``);
  lines.push(`- 执行时间：${new Date().toISOString()}`);
  if (apply.snapshot) lines.push(`- 修改前完整备份：\`${apply.snapshot.backupDir}\`（${String(apply.snapshot.files)} 个文件）`);
  lines.push("");

  lines.push("## 结论对比", "");
  lines.push("| 项目 | 修复前 | 修复后 |", "| --- | --- | --- |");
  lines.push(`| 结论 | ${verdictText(before.summary.verdict)} | ${verdictText(after.summary.verdict)} |`);
  lines.push(`| 错误 | ${String(before.summary.counts.error)} | ${String(after.summary.counts.error)} |`);
  lines.push(`| 警告 | ${String(before.summary.counts.warn)} | ${String(after.summary.counts.warn)} |`);
  lines.push(`| 提示 | ${String(before.summary.counts.info)} | ${String(after.summary.counts.info)} |`);
  lines.push(
    `| 原理图 DRC | ${String(before.summary.nativeDrc.schematicIssues)} | ${String(after.summary.nativeDrc.schematicIssues)} |`,
    `| PCB DRC | ${String(before.summary.nativeDrc.pcbIssues)} | ${String(after.summary.nativeDrc.pcbIssues)} |`,
  );
  lines.push("");

  lines.push("## 逐规则对比", "");
  lines.push("| 规则 | 修复前(错/警) | 修复后(错/警) |", "| --- | --- | --- |");
  const rules = new Map<string, { name: string; before: [number, number]; after: [number, number] }>();
  for (const rule of before.summary.byRule) rules.set(rule.ruleId, { name: rule.name, before: [rule.counts.error, rule.counts.warn], after: [0, 0] });
  for (const rule of after.summary.byRule) {
    const entry = rules.get(rule.ruleId) ?? { name: rule.name, before: [0, 0] as [number, number], after: [0, 0] as [number, number] };
    entry.after = [rule.counts.error, rule.counts.warn];
    rules.set(rule.ruleId, entry);
  }
  for (const [, entry] of rules) {
    lines.push(`| ${entry.name} | ${String(entry.before[0])} / ${String(entry.before[1])} | ${String(entry.after[0])} / ${String(entry.after[1])} |`);
  }
  lines.push("");

  if (before.bom) {
    lines.push("## BOM 降本对比", "");
    lines.push("| 指标 | 修复前 | 修复后 |", "| --- | ---: | ---: |");
    lines.push(`| 缺立创编号 | ${String(before.bom.totals.missingLcsc)} | ${String(after.bom?.totals.missingLcsc ?? "-")} |`);
    lines.push(`| 缺参数值 | ${String(before.bom.totals.missingValue)} | ${String(after.bom?.totals.missingValue ?? "-")} |`);
    lines.push(`| 扩展库/未知库 | ${String(before.bom.totals.extendedOrUnknown)} | ${String(after.bom?.totals.extendedOrUnknown ?? "-")} |`);
    lines.push(
      `| 预计单次下单省换料费 | ¥${before.bom.totals.estimatedChangeoverSaving.toFixed(2)} | ¥${(after.bom?.totals.estimatedChangeoverSaving ?? 0).toFixed(2)} |`,
    );
    lines.push("");
  }

  lines.push("## 修改清单（Diff）", "");
  lines.push("| # | 类型 | 对象 | 变更 | 结果 |", "| ---: | --- | --- | --- | --- |");
  plan.patches.forEach((patch, index) => {
    const result = apply.results.find((r) => r.id === patch.id);
    lines.push(
      `| ${String(index + 1)} | ${patch.kind} | ${patch.target} | ${escapeCell(patch.detail)} | ${result ? (result.ok ? "✅ 已执行" : `❌ ${escapeCell(result.message)}`) : "-"} |`,
    );
  });
  lines.push("");
  if ((plan.notes ?? []).length > 0) {
    lines.push("### 计划说明", "");
    for (const note of plan.notes ?? []) lines.push(`- ${note}`);
    lines.push("");
  }
  if ((plan.suggestions ?? []).length > 0) {
    lines.push("### 建议值（未自动写入）", "");
    lines.push("| 位号 | 建议值 | 说明 |", "| --- | --- | --- |");
    for (const s of plan.suggestions ?? []) lines.push(`| ${s.designator} | ${s.value} | ${escapeCell(s.reason)} |`);
    lines.push("");
  }

  const newDesignators = apply.results
    .map((r) => (r.evidence && typeof r.evidence.designator === "string" ? r.evidence.designator : null))
    .filter((v): v is string => v !== null);
  if (newDesignators.length > 0) {
    lines.push(`新增/写入位号：${[...new Set(newDesignators)].join("、")}`, "");
  }

  lines.push("## 截图", "");
  lines.push(`- 修改前：${apply.screenshotBefore ? `\`${apply.screenshotBefore}\`` : "未取到"}`);
  lines.push(`- 修改后：${apply.screenshotAfter ? `\`${apply.screenshotAfter}\`` : "未取到"}`);
  lines.push("");

  lines.push("## 原理图 → PCB 同步", "");
  if (apply.pcbSync && apply.pcbSync.attempted && apply.pcbSync.ok) {
    lines.push(`- ✅ ${apply.pcbSync.message}（官方 API：\`pcb_Document.importChanges(undefined, true)\`）。`);
  } else if (apply.pcbSync && apply.pcbSync.attempted) {
    lines.push(`- ⚠️ 已完成原理图修复，待同步更新 PCB（${apply.pcbSync.message}）。`);
  } else if (apply.pcbSync && apply.pcbSync.message) {
    lines.push(`- ⚠️ ${apply.pcbSync.message}。`);
  } else {
    lines.push("- 已完成原理图修复，待同步更新 PCB（本次未触发同步）。");
  }
  lines.push("");

  if (apply.snapshot) {
    // 快照是整个工程目录；回滚 = 先删工程目录，再把快照目录复制回原目录名
    const projectDir = dirname(before.project.sourcePath);
    lines.push("## 回滚", "");
    lines.push("```powershell");
    lines.push(`Remove-Item -Recurse -Force '${projectDir}'`);
    lines.push(`Copy-Item -Recurse '${apply.snapshot.backupDir}' '${projectDir}'`);
    lines.push("```", "");
  }
  return lines.join("\n");
}

function verdictText(verdict: ReportData["summary"]["verdict"]): string {
  return verdictLabel(verdict);
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\n/g, " ");
}
