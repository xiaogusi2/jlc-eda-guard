/** 确定性排障摘要：规则问题与 BOM 单件建议分开计数（node --test，无需 EDA）。 */
import test from "node:test";
import assert from "node:assert/strict";
import { analyzeProject } from "../src/agent/explain.js";
import { auditBom } from "../src/bom/audit.js";
import { finding } from "../src/rules/types.js";
import type { RuleRunSummary } from "../src/rules/index.js";
import { makeComponent, makeIR } from "./helpers.js";

function bomWithTwoIssueItems() {
  const ir = makeIR({
    components: [
      makeComponent({ designator: "R1", kind: "resistor", value: "" }),
      makeComponent({ designator: "C1", kind: "capacitor", value: "100nF", footprint: "0402" }),
      makeComponent({
        designator: "R2",
        kind: "resistor",
        value: "10k",
        footprint: "0402",
        supplierPart: "C25804",
        lcscClass: "Basic Part",
      }),
    ],
  });
  return auditBom(ir);
}

function runWithTwoFindings(): RuleRunSummary {
  const findings = [
    finding("NATIVE_DRC", "error", "PCB DRC Netlist Error", "PCB 与原理图网络表不一致", {}, { errorType: "Netlist Error" }),
    finding("SINGLE_ENDED_NET", "warn", "网络 DRDY 只连接了 U1.15", "该网络只有 1 个引脚", { designators: ["U1"], nets: ["DRDY"] }),
  ];
  return {
    findings,
    counts: { error: 1, warn: 1, info: 0 },
    byRule: [
      { ruleId: "NATIVE_DRC", name: "官方 DRC 聚合", counts: { error: 1, warn: 0, info: 0 } },
      { ruleId: "SINGLE_ENDED_NET", name: "单端网络/缺值", counts: { error: 0, warn: 1, info: 0 } },
    ],
  };
}

test("排障摘要把规则问题与 BOM 单件建议分开计数", () => {
  const bom = bomWithTwoIssueItems();
  const consultation = analyzeProject({
    projectPath: "C:/memory/unit-test.eprj3",
    run: runWithTwoFindings(),
    bom,
    plan: null,
    question: "为什么过不了？",
  });

  // 问题只命中 errors 主题：规则侧只保留 1 条 error，BOM 侧 2 条单件建议不应混入规则计数
  const ruleCauses = consultation.causes.filter((c) => c.severity !== "bom");
  const bomCauses = consultation.causes.filter((c) => c.severity === "bom");
  assert.equal(ruleCauses.length, 1);
  assert.equal(bomCauses.length, 2);
  assert.match(consultation.summary, /相关规则问题 1 条，BOM 单件建议 2 条，见下方列表/);
  assert.doesNotMatch(consultation.summary, /根因\/问题共/);
});

test("只问 BOM 时规则问题计 0，不把规则 finding 算进建议列表", () => {
  const bom = bomWithTwoIssueItems();
  const consultation = analyzeProject({
    projectPath: "C:/memory/unit-test.eprj3",
    run: runWithTwoFindings(),
    bom,
    plan: null,
    question: "BOM 能怎么降本？",
  });
  assert.equal(consultation.causes.filter((c) => c.severity !== "bom").length, 0);
  assert.equal(consultation.causes.filter((c) => c.severity === "bom").length, 2);
  assert.match(consultation.summary, /相关规则问题 0 条，BOM 单件建议 2 条，见下方列表/);
});
