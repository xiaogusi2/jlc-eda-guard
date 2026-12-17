/** 规则引擎的公共类型。 */
import type { ProjectIR } from "../eprj3/types.js";

export type Severity = "error" | "warn" | "info";

export interface FindingRefs {
  designators: string[];
  nets: string[];
  /** 形如 "U3.8"/"C5.1" 的引脚引用 */
  pins: string[];
}

export interface Finding {
  /** 规则稳定 id，如 CC_PULLDOWN */
  ruleId: string;
  severity: Severity;
  title: string;
  message: string;
  refs: FindingRefs;
  /** 规则自己的结构化证据，报告里原样展示 */
  evidence: Record<string, unknown>;
  /** 稳定机器码（供 planner / 报告按语义匹配，不依赖中文标题） */
  code?: string;
}

export interface Rule {
  id: string;
  name: string;
  description: string;
  run: (ir: ProjectIR) => Finding[];
}

export function finding(
  ruleId: string,
  severity: Severity,
  title: string,
  message: string,
  refs: Partial<FindingRefs>,
  evidence: Record<string, unknown> = {},
  code?: string,
): Finding {
  return {
    ruleId,
    severity,
    title,
    message,
    refs: {
      designators: refs.designators ?? [],
      nets: refs.nets ?? [],
      pins: refs.pins ?? [],
    },
    evidence,
    ...(code ? { code } : {}),
  };
}
