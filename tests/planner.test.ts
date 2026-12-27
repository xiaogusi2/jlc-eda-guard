/** ECO planner：code 驱动修复、局部电源决策、缺值只建议不自动改、跨页新位号。 */
import test from "node:test";
import assert from "node:assert/strict";
import { auditBom } from "../src/bom/audit.js";
import { buildEcoPlan, pickPowerNet, proposeValue } from "../src/eco/planner.js";
import { validateEcoPlan } from "../src/core/constraints.js";
import { runRules } from "../src/rules/index.js";
import { makeComponent, makeIR, makeNet, pin } from "./helpers.js";

const PROJECT = "C:/x/project.eprj3";

test("planner：缺参数值默认只写入报告建议，不生成 set-value；--auto-values 才生成并带 confidence", () => {
  const ir = makeIR({
    components: [makeComponent({ designator: "R1", kind: "resistor", value: "", footprint: "0402", name: "N" })],
    nets: [makeNet("VCC", [pin("R1", "2", "2")]), makeNet("LED_A", [pin("R1", "1", "1")])],
  });
  const run = runRules(ir);
  const audit = auditBom(ir);
  assert.ok(audit.items.some((i) => i.designator === "R1" && i.issues.includes("MISSING_VALUE")));

  const plan = buildEcoPlan(ir, audit, run, { projectPath: PROJECT });
  assert.equal(plan.patches.some((p) => p.kind === "set-value"), false);
  assert.ok(plan.suggestions?.some((s) => s.designator === "R1" && s.value.length > 0));
  assert.ok(plan.notes?.some((n) => /R1 缺少参数值.*仅写入报告/.test(n)));

  const auto = buildEcoPlan(ir, audit, run, { projectPath: PROJECT, autoValues: true });
  const patch = auto.patches.find((p) => p.kind === "set-value");
  assert.ok(patch);
  assert.equal(patch?.target, "R1");
  assert.equal(typeof patch?.confidence, "number");
  assert.ok(patch?.params["Value"] === patch?.params["Name"]);
  assert.equal(validateEcoPlan(auto, ir).ok, true);
});

test("proposeValue：按信号类型推断（I2C/CC/LED 限流/通用）", () => {
  const ir = makeIR({
    components: [
      makeComponent({ designator: "R1", kind: "resistor", value: "" }),
      makeComponent({ designator: "R2", kind: "resistor", value: "" }),
      makeComponent({ designator: "R3", kind: "resistor", value: "" }),
      makeComponent({ designator: "R4", kind: "resistor", value: "" }),
      makeComponent({ designator: "C1", kind: "capacitor", value: "" }),
    ],
    nets: [
      makeNet("I2C_SDA", [pin("R1", "1", "1"), pin("U1", "1", "SDA")]),
      makeNet("CC1", [pin("R2", "1", "1"), pin("J1", "A5", "CC1")]),
      makeNet("VCC", [pin("R3", "2", "2")]),
      makeNet("LED_K", [pin("R3", "1", "1"), pin("LED1", "1", "A")]),
      makeNet("VCC", [pin("R4", "2", "2")]),
      makeNet("SIG", [pin("R4", "1", "1"), pin("U2", "1", "X")]),
    ],
  });
  const items = auditBom(ir).items;
  const item = (d: string) => items.find((i) => i.designator === d)!;
  assert.equal(proposeValue(ir, item("R1")), "4.7k");
  assert.equal(proposeValue(ir, item("R2")), "5.1k");
  assert.equal(proposeValue(ir, item("R3")), "1k");
  assert.equal(proposeValue(ir, item("R4")), "10k");
  assert.equal(proposeValue(ir, item("C1")), "100nF");
});

test("CC 补丁：按 IR 全量 R 位号（跨页）取 max+1，逐补丁递增并带 GND 与基础库编号", () => {
  const ir = makeIR({
    components: [
      makeComponent({ designator: "J1", kind: "connector", name: "TYPE-C", page: "P1" }),
      makeComponent({ designator: "R99", kind: "resistor", value: "10k", page: "P2" }),
    ],
    nets: [
      makeNet("CC1", [pin("J1", "A5", "CC1")]),
      makeNet("CC2", [pin("J1", "B5", "CC2")]),
      makeNet("GND", [pin("J1", "A1", "GND")]),
    ],
  });
  const plan = buildEcoPlan(ir, auditBom(ir), runRules(ir), { projectPath: PROJECT });
  const cc = plan.patches.filter((p) => p.kind === "add-cc-pulldown");
  assert.equal(cc.length, 2);
  assert.deepEqual(cc.map((p) => p.target).sort(), ["J1.CC1", "J1.CC2"]);
  const designators = cc.map((p) => p.params["designator"]).sort();
  assert.deepEqual(designators, ["R100", "R101"]);
  for (const patch of cc) {
    assert.equal(patch.params["powerNet"], "GND");
    assert.match(String(patch.params["lcsc"]), /^C\d+$/);
  }
  const validated = validateEcoPlan(plan, ir);
  assert.equal(validated.ok, true, validated.errors.join("; "));
});

test("I2C 补丁：只在局部电源存在时生成；找不到电源不兜底 VCC 并写入报告说明", () => {
  const noPower = makeIR({
    components: [makeComponent({ designator: "U1", kind: "ic", name: "MCU" }), makeComponent({ designator: "U2", kind: "ic", name: "SENSOR" })],
    nets: [
      makeNet("I2C_SDA", [pin("U1", "1", "SDA"), pin("U2", "1", "SDA")]),
      makeNet("GND", [pin("U1", "2", "GND"), pin("U2", "2", "GND")]),
    ],
  });
  assert.equal(pickPowerNet(noPower, "I2C_SDA", "U1"), null);
  const blocked = buildEcoPlan(noPower, auditBom(noPower), runRules(noPower), { projectPath: PROJECT });
  assert.equal(blocked.patches.some((p) => p.kind === "add-i2c-pullup"), false);
  assert.ok(blocked.notes?.some((n) => /找不到局部电源网络/.test(n)));

  const withPower = makeIR({
    components: [makeComponent({ designator: "U1", kind: "ic", name: "MCU" }), makeComponent({ designator: "U2", kind: "ic", name: "SENSOR" })],
    nets: [
      makeNet("I2C_SDA", [pin("U1", "1", "SDA"), pin("U2", "1", "SDA")]),
      makeNet("GND", [pin("U1", "2", "GND"), pin("U2", "2", "GND")]),
      makeNet("VBUS", [pin("U1", "3", "VBUS")]),
      makeNet("VCC", [pin("U3", "4", "VCC")]),
    ],
  });
  // 锚点 U1 自己的电源引脚是 VBUS → 应选 VBUS（不是全局 VCC 兜底）
  assert.equal(pickPowerNet(withPower, "I2C_SDA", "U1"), "VBUS");
  const plan = buildEcoPlan(withPower, auditBom(withPower), runRules(withPower), { projectPath: PROJECT });
  const i2c = plan.patches.find((p) => p.kind === "add-i2c-pullup");
  assert.ok(i2c);
  assert.equal(i2c?.params["powerNet"], "VBUS");
  assert.match(String(i2c?.params["lcsc"]), /^C\d+$/);
  assert.equal(validateEcoPlan(plan, withPower).ok, true, validateEcoPlan(plan, withPower).errors.join("; "));
});

test("I2C 补丁：只从锚点器件自身引脚找电源，不跨器件扩散；找不到电源不生成补丁", () => {
  const ir = makeIR({
    components: [
      makeComponent({ designator: "U1", kind: "ic", name: "MCU" }),
      makeComponent({ designator: "U2", kind: "ic", name: "SENSOR" }),
    ],
    nets: [
      makeNet("I2C_SCL", [pin("U1", "1", "SCL"), pin("U2", "1", "SCL")]),
      makeNet("3V3", [pin("U2", "3", "VCC")]),
      makeNet("GND", [pin("U1", "2", "GND"), pin("U2", "2", "GND")]),
    ],
  });
  // U2 有 3V3，但锚点 U1 自身没有电源引脚 → 不能跨器件选 U2 的 3V3
  assert.equal(pickPowerNet(ir, "I2C_SCL", "U1"), null);
  const plan = buildEcoPlan(ir, auditBom(ir), runRules(ir), { projectPath: PROJECT });
  assert.equal(plan.patches.some((p) => p.kind === "add-i2c-pullup"), false);
  assert.ok(plan.notes?.some((n) => /找不到局部电源网络/.test(n)));
});

test("planner：PD 芯片集成 Rd 的 info 与屏幕接口 warn 不生成自动补丁", () => {
  const pd = makeIR({
    components: [
      makeComponent({ designator: "J1", kind: "connector", name: "TYPE-C" }),
      makeComponent({ designator: "U1", kind: "ic", name: "CH224K", value: "CH224K" }),
    ],
    nets: [
      makeNet("CC1", [pin("J1", "A5", "CC1"), pin("U1", "1", "CC1")]),
      makeNet("CC2", [pin("J1", "B5", "CC2"), pin("U1", "2", "CC2")]),
    ],
  });
  const pdRun = runRules(pd);
  assert.ok(pdRun.findings.some((f) => f.code === "CC_PD_IC_INTEGRATED" && f.severity === "info"));
  const pdPlan = buildEcoPlan(pd, auditBom(pd), pdRun, { projectPath: PROJECT });
  assert.equal(pdPlan.patches.some((p) => p.kind === "add-cc-pulldown"), false);

  const screen = makeIR({
    components: [
      makeComponent({ designator: "U1", kind: "ic", name: "MCU" }),
      makeComponent({ designator: "U2", kind: "ic", name: "LCD" }),
    ],
    nets: [
      makeNet("LCD_SCL", [pin("U1", "1", "SCL"), pin("U2", "1", "SCL")]),
      makeNet("VCC", [pin("U1", "2", "VCC")]),
    ],
  });
  const screenRun = runRules(screen);
  assert.ok(screenRun.findings.some((f) => f.code === "I2C_MISSING_PULLUP" && f.severity === "warn"));
  const screenPlan = buildEcoPlan(screen, auditBom(screen), screenRun, { projectPath: PROJECT });
  assert.equal(screenPlan.patches.some((p) => p.kind === "add-i2c-pullup"), false);
});
