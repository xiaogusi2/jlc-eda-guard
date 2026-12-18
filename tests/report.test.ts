/** 报告结论分级 + 官方原理图 DRC 跨页去重/归属（node --test，无需 EDA）。 */
import test from "node:test";
import assert from "node:assert/strict";
import { reportToMarkdown, type ReportData } from "../src/report/markdown.js";
import { verdictLabel, verdictPlain } from "../src/report/labels.js";
import { verdict } from "../src/rules/index.js";
import { buildProjectIR, type RawExtraction } from "../src/eprj3/ir-extractor.js";
import { renderHtmlReport } from "../src/report/html.js";

function reportWith(verdictValue: ReportData["summary"]["verdict"]): ReportData {
  return {
    schemaVersion: 1,
    generatedAt: "2026-01-01T00:00:00.000Z",
    project: {
      name: "unit-report",
      sourcePath: "C:/memory/unit-report.eprj3",
      uuid: null,
      schematicPages: ["P1"],
      pcbName: null,
      componentCount: 0,
      netCount: 0,
      pcbComponentCount: 0,
    },
    summary: {
      verdict: verdictValue,
      counts: { error: verdictValue === "fail" ? 1 : 0, warn: verdictValue === "warn" ? 1 : 0, info: 0 },
      byRule: [],
      nativeDrc: { schematicIssues: 0, pcbIssues: 0, pcbState: "passed", warnings: [] },
    },
    findings: [],
    bom: null,
  };
}

test("结论分级：仅 error>0 才不通过，仅有警告显示“有警告（建议核对）”", () => {
  assert.equal(verdict({ error: 0, warn: 0, info: 0 }), "pass");
  assert.equal(verdict({ error: 0, warn: 2, info: 0 }), "warn");
  assert.equal(verdict({ error: 1, warn: 0, info: 0 }), "fail");

  assert.equal(verdictLabel("warn"), "⚠️ 有警告（建议核对）");
  assert.equal(verdictPlain("warn"), "有警告（建议核对）");
  assert.equal(verdictLabel("fail"), "❌ 不通过");

  const warnMd = reportToMarkdown(reportWith("warn"));
  assert.match(warnMd, /⚠️ 有警告（建议核对）/);
  assert.doesNotMatch(warnMd, /❌ 不通过/);

  const failMd = reportToMarkdown(reportWith("fail"));
  assert.match(failMd, /❌ 不通过/);
});

test("官方原理图 DRC：跨页重复结果只保留一条，并按 primitives.sheet 归属真实图页", () => {
  // 模拟 GD32E230：sch_Drc.check 返回全工程结果，两个图页都返回同一条 SIM 页上的 MISSFOOTPRINT。
  const repeated = {
    type: "warn",
    rule: "MISSFOOTPRINT",
    primitives: [{ primitiveId: "p-sim-v1", sheet: "page-sim", name: "V1($1I1)" }],
  };
  const raw: RawExtraction = {
    project: { friendlyName: "drc-dedupe" },
    pages: [
      { name: "P1", uuid: "page-p1", designators: ["U1"], drc: [repeated], drcError: null },
      { name: "SIM电源仿真", uuid: "page-sim", designators: ["V1"], drc: [repeated], drcError: null },
    ],
    files: {},
    pcb: null,
    warnings: [],
  };
  const ir = buildProjectIR("C:/memory/drc-dedupe.eprj3", raw, { components: {} });
  const issues = ir.nativeDrc.schematic;
  assert.equal(issues.length, 1);
  const issue = issues[0];
  assert.ok(issue);
  assert.equal(issue.rule, "MISSFOOTPRINT");
  assert.equal(issue.page, "SIM电源仿真");
  assert.equal(issue.pageUuid, "page-sim");
});

test("HTML 报告：渲染 plan.notes 与“建议值（未自动写入）”，不丢建议", () => {
  const html = renderHtmlReport({
    before: reportWith("warn"),
    plan: {
      schemaVersion: 1,
      projectPath: "C:/memory/unit-report.eprj3",
      createdAt: "2026-01-01T00:00:00.000Z",
      patches: [],
      summary: { total: 0, byKind: {} },
      notes: ["找不到局部电源网络，I2C 上拉补丁未生成 <未自动修改>"],
      suggestions: [{ designator: "R1", value: "4.7k", reason: "I2C 上拉常用值" }],
    },
    generatedAt: "2026-01-01T00:00:00.000Z",
  });
  assert.match(html, /找不到局部电源网络/);
  assert.match(html, /&lt;未自动修改&gt;/);
  assert.match(html, /建议值（未自动写入）/);
  assert.match(html, /R1<\/code> 建议值 <b>4\.7k<\/b>/);
});
