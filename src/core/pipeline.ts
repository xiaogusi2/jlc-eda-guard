/**
 * 统一核心管道：所有入口（CLI inspect/eco/copilot、MCP 工具、agent）共用这一套底层代码。
 *   .eprj3 → ProjectIR（缓存 data/tmp/ir-cache）→ 确定性规则 → BOM 审计 → 报告
 */
import { extractProjectIR } from "../eprj3/ir-extractor.js";
import type { ExtractOptions } from "../eprj3/ir-extractor.js";
import type { SnapshotOptions } from "./project-scope.js";
import type { LcedaClient } from "../eda-bridge/client.js";
import type { ProjectIR } from "../eprj3/types.js";
import { runRules, type RuleRunSummary } from "../rules/index.js";
import { auditBom, type BomAudit } from "../bom/audit.js";
import { buildReport, type ReportData } from "../report/markdown.js";
import { pcbSyncAllowed } from "./constraints.js";

export interface InspectOptions {
  cacheDir?: string;
  noCache?: boolean;
  timeoutMs?: number;
  onProgress?: (message: string) => void;
  /** 目录范围/预算选项（缓存指纹扫描与快照使用同一范围限制） */
  scope?: SnapshotOptions;
}

export interface InspectOutcome {
  ir: ProjectIR;
  run: RuleRunSummary;
  bom: BomAudit;
  report: ReportData;
  netlistPath: string;
  cachePath: string;
  fromCache: boolean;
}

/** 取出 IR → 跑全部确定性规则 → BOM 审计 → 体检报告。 */
export async function inspectProject(
  client: LcedaClient,
  projectPath: string,
  options: InspectOptions = {},
): Promise<InspectOutcome> {
  const extractOptions: ExtractOptions = {};
  if (options.cacheDir !== undefined) extractOptions.cacheDir = options.cacheDir;
  if (options.noCache !== undefined) extractOptions.noCache = options.noCache;
  if (options.timeoutMs !== undefined) extractOptions.timeoutMs = options.timeoutMs;
  if (options.onProgress !== undefined) extractOptions.onProgress = options.onProgress;
  if (options.scope !== undefined) extractOptions.scope = options.scope;
  const extracted = await extractProjectIR(client, projectPath, extractOptions);
  const run = runRules(extracted.ir);
  const bom = auditBom(extracted.ir);
  const report = buildReport(extracted.ir, run, bom);
  return {
    ir: extracted.ir,
    run,
    bom,
    report,
    netlistPath: extracted.netlistPath,
    cachePath: extracted.cachePath,
    fromCache: extracted.fromCache,
  };
}

/** 修复前 PCB 是否与原理图一致（存在 Netlist Error 即不一致，不能自动同步以免破坏既有布局）。 */
export function isPcbConsistentWithSchematic(ir: ProjectIR): boolean {
  return pcbSyncAllowed(ir);
}

/** 体检结果精简摘要（给 MCP / 终端输出用）。 */
export function summarizeReport(report: ReportData): Record<string, unknown> {
  return {
    verdict: report.summary.verdict,
    counts: report.summary.counts,
    byRule: report.summary.byRule,
    nativeDrc: report.summary.nativeDrc,
    bom: report.bom
      ? {
          totals: report.bom.totals,
          issueItems: report.bom.items.filter((i) => i.included && i.issues.length > 0).length,
          substitutionGroups: report.bom.substitutionGroups.length,
        }
      : null,
    project: report.project,
    findings: report.findings.map((f) => ({
      ruleId: f.ruleId,
      severity: f.severity,
      title: f.title,
      message: f.message,
      refs: f.refs,
    })),
  };
}
