/** 规则引擎：注册全部规则并统一执行。 */
import type { ProjectIR } from "../eprj3/types.js";
import { ccPullDownRule } from "./cc-pulldown.js";
import { decouplingRule } from "./decoupling.js";
import { i2cPullUpRule } from "./i2c-pullup.js";
import { nativeDrcRule } from "./native-drc.js";
import { singleEndedNetRule } from "./single-ended.js";
import type { Finding, Rule, Severity } from "./types.js";
import { uartCrossoverRule } from "./uart-crossover.js";

export const ALL_RULES: readonly Rule[] = [
  ccPullDownRule,
  i2cPullUpRule,
  uartCrossoverRule,
  singleEndedNetRule,
  decouplingRule,
  nativeDrcRule,
];

export interface RuleRunSummary {
  findings: Finding[];
  counts: Record<Severity, number>;
  byRule: Array<{ ruleId: string; name: string; counts: Record<Severity, number> }>;
}

export function runRules(ir: ProjectIR, rules: readonly Rule[] = ALL_RULES): RuleRunSummary {
  const findings: Finding[] = [];
  for (const rule of rules) {
    findings.push(...rule.run(ir));
  }

  const counts: Record<Severity, number> = { error: 0, warn: 0, info: 0 };
  for (const finding of findings) counts[finding.severity] += 1;

  const byRule = rules.map((rule) => {
    const ruleFindings = findings.filter((f) => f.ruleId === rule.id);
    const ruleCounts: Record<Severity, number> = { error: 0, warn: 0, info: 0 };
    for (const f of ruleFindings) ruleCounts[f.severity] += 1;
    return { ruleId: rule.id, name: rule.name, counts: ruleCounts };
  });

  // 输出稳定排序：error -> warn -> info，同级按规则 id 与描述
  const order: Record<Severity, number> = { error: 0, warn: 1, info: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity] || a.ruleId.localeCompare(b.ruleId) || a.title.localeCompare(b.title));

  return { findings, counts, byRule };
}

/** 综合结论：有 error 即不通过 */
export function verdict(counts: Record<Severity, number>): "fail" | "warn" | "pass" {
  if (counts.error > 0) return "fail";
  if (counts.warn > 0) return "warn";
  return "pass";
}
