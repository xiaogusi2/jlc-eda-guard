/**
 * 规则 6：官方 DRC 聚合。
 * 原理图 sch_Drc.check 与 PCB pcb_Drc.checkDetailed 的结果分级汇总，
 * 并尽量关联到具体位号。
 */
import type { Finding, Rule } from "./types.js";
import { finding } from "./types.js";

export const nativeDrcRule: Rule = {
  id: "NATIVE_DRC",
  name: "官方 DRC 聚合",
  description: "汇总原理图与 PCB 原生 DRC 结果",
  run(ir) {
    const findings: Finding[] = [];
    const drc = ir.nativeDrc;

    for (const issue of drc.schematic) {
      const where = issue.primitives.join(", ");
      findings.push(
        finding(
          "NATIVE_DRC",
          issue.severity,
          `原理图 DRC ${issue.rule}（${issue.page}）`,
          `${issue.rule}: ${where || "无图元信息"}`,
          { designators: issue.designators },
          { source: "schematic", page: issue.page, rule: issue.rule, rawType: issue.rawType, primitives: issue.primitives },
        ),
      );
    }

    for (const issue of drc.pcb) {
      const isNetlist = /netlist/i.test(issue.errorType) || /netlist/i.test(issue.rule);
      const parts: string[] = [];
      if (issue.padRef) {
        const net = issue.padRef.net ? `，网络 ${issue.padRef.net}` : "，网络未分配";
        parts.push(`焊盘 ${issue.padRef.designator}.${issue.padRef.padNumber}${net}`);
      }
      if (issue.padRef2) {
        const net = issue.padRef2.net ? `，网络 ${issue.padRef2.net}` : "，网络未分配";
        parts.push(`焊盘 ${issue.padRef2.designator}.${issue.padRef2.padNumber}${net}`);
      }
      if (parts.length > 0) {
        parts.push(`坐标 (${issue.position.x.toFixed(2)}, ${issue.position.y.toFixed(2)}) mm`);
      }
      const rawObjects = [issue.obj1, issue.obj2].filter((o) => o && o !== "Common");
      if (rawObjects.length > 0) parts.push(`原始对象 ${rawObjects.join(" / ")}`);
      const explanation = issue.explanation?.trim() ?? "";
      if (explanation && explanation !== issue.rule && !/^Common(\s*[:：]\s*Common)?$/i.test(explanation)) {
        parts.push(explanation);
      }
      if (parts.length === 0) parts.push(issue.explanation || "官方未给出对象信息");

      findings.push(
        finding(
          "NATIVE_DRC",
          isNetlist ? "error" : issue.severity,
          `PCB DRC ${issue.errorType || issue.rule}`,
          parts.join("；"),
          { designators: issue.designators },
          {
            source: "pcb",
            rule: issue.rule,
            errorType: issue.errorType,
            positionMm: issue.position,
            globalIndex: issue.globalIndex,
            obj1: issue.obj1,
            obj1Type: issue.obj1Type,
            obj2: issue.obj2,
            obj2Type: issue.obj2Type,
            padRef: issue.padRef,
          },
        ),
      );
    }

    return findings;
  },
};
