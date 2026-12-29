/** BOM 字典匹配与价格/换料费估算的单元测试（合成字典 + 仓库真实字典各一组）。 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditBom, bomIssueCount } from "../src/bom/audit.js";
import {
  findSubstitute,
  loadDictionary,
  normalizePackage,
  parseCapacitance,
  type BasicPartDictionary,
} from "../src/bom/dictionary.js";
import { makeComponent, makeIR } from "./helpers.js";

function syntheticDictionary(): BasicPartDictionary {
  return {
    schemaVersion: 1,
    source: "unit-test",
    updatedAt: "2026-01-01",
    currency: "CNY",
    disclaimer: "仅用于单元测试",
    assumptions: {
      smtChangeoverFeePerPart: 3,
      changeoverFeeNote: "按每颗唯一扩展物料 ¥3/单估算",
      priceBasis: "千片参考价",
    },
    parts: [
      { lcsc: "C100", kind: "resistor", package: "0402", value: "5.1k", spec: { ohm: 5100 }, basic: true, verified: true, price: 0.002, description: "0402 5.1k basic" },
      { lcsc: "C200", kind: "capacitor", package: "0603", value: "100nF", spec: { capacitanceF: 1e-7 }, basic: true, verified: true, price: 0.003, description: "0603 100nF basic" },
      { lcsc: "C300", kind: "diode", package: "SOD-123", value: "1N4148W", aliases: ["1N4148"], spec: {}, basic: true, verified: true, price: 0.01, description: "diode basic" },
      { lcsc: "C400", kind: "resistor", package: "0402", value: "4.7k", spec: { ohm: 4700 }, basic: false, verified: true, price: 0.001, description: "non-basic extended resistor" },
    ],
  };
}

test("字典工具：封装归一化、电容值解析", () => {
  assert.equal(normalizePackage("R0402"), "0402");
  assert.equal(normalizePackage("C0603"), "0603");
  assert.equal(normalizePackage("0603"), "0603");
  assert.equal(normalizePackage("SOD-123"), "SOD-123");
  assert.equal(normalizePackage("smd_1206"), "1206");
  assert.equal(normalizePackage("SMD3225-4P"), "SMD3225");
  assert.equal(normalizePackage("SMD3215-2P"), "SMD3215");
  assert.equal(normalizePackage("HC-49S-SMD"), "HC-49S");
  assert.equal(normalizePackage("SOT-223"), "SOT-223");
  assert.equal(normalizePackage("TO-252"), "TO-252");
  assert.equal(normalizePackage("CustomPkg"), "CUSTOMPKG");

  assert.ok(Math.abs((parseCapacitance("100nF") ?? 0) - 1e-7) < 1e-15);
  assert.ok(Math.abs((parseCapacitance("10uF") ?? 0) - 1e-5) < 1e-12);
  assert.ok(Math.abs((parseCapacitance("4u7") ?? 0) - 4.7e-6) < 1e-12);
  assert.ok(Math.abs((parseCapacitance("4.7μF") ?? 0) - 4.7e-6) < 1e-12);
  assert.equal(parseCapacitance("abc"), null);
});

test("findSubstitute：同封装同规格才给平替，不兼容返回 null", () => {
  const dict = syntheticDictionary();
  const hit = findSubstitute(dict, makeComponent({ designator: "R1", kind: "resistor", value: "5.1k", footprint: "0402" }));
  assert.equal(hit?.part.lcsc, "C100");
  assert.match(hit?.reason ?? "", /同封装 0402/);

  const wrongPkg = findSubstitute(dict, makeComponent({ designator: "R2", kind: "resistor", value: "5.1k", footprint: "0603" }));
  assert.equal(wrongPkg, null);

  const wrongValue = findSubstitute(dict, makeComponent({ designator: "R3", kind: "resistor", value: "10k", footprint: "0402" }));
  assert.equal(wrongValue, null);

  // 非基础库候选不会被推荐
  const nonBasic = findSubstitute(dict, makeComponent({ designator: "R4", kind: "resistor", value: "4.7k", footprint: "0402" }));
  assert.equal(nonBasic, null);

  const cap = findSubstitute(dict, makeComponent({ designator: "C1", kind: "capacitor", value: "100nF", footprint: "0603" }));
  assert.equal(cap?.part.lcsc, "C200");

  // 型号/别名命中
  const diode = findSubstitute(dict, makeComponent({ designator: "D1", kind: "diode", name: "1N4148W", footprint: "SOD-123" }));
  assert.equal(diode?.part.lcsc, "C300");

  const noValue = findSubstitute(dict, makeComponent({ designator: "R5", kind: "resistor", value: "", footprint: "0402" }));
  assert.equal(noValue, null);
});

test("auditBom：问题归类、平替分组与换料费估算口径", () => {
  const dict = syntheticDictionary();
  const ir = makeIR({
    components: [
      makeComponent({ designator: "R1", kind: "resistor", value: "5.1k", footprint: "0402", supplierPart: "C999", lcscClass: "Extended Part" }),
      makeComponent({ designator: "R2", kind: "resistor", value: "5.1k", footprint: "R0402", supplierPart: "C999", lcscClass: "Extended Part" }),
      makeComponent({ designator: "R3", kind: "resistor", value: "4.7k", footprint: "0402", supplierPart: "C998", lcscClass: "Extended Part" }),
      makeComponent({ designator: "R4", kind: "resistor", value: "", footprint: "0402", supplierPart: "C100", lcscClass: "Basic Part" }),
      makeComponent({ designator: "U1", kind: "ic", name: "MCU", footprint: "LQFP-48", supplierPart: "", lcscClass: "" }),
      makeComponent({ designator: "C1", kind: "capacitor", value: "100nF", footprint: "0603", supplierPart: "C200", lcscClass: "Basic Part" }),
      makeComponent({ designator: "C2", kind: "capacitor", value: "100nF", footprint: "0603", supplierPart: "", lcscClass: "" }),
      makeComponent({ designator: "D1", kind: "diode", name: "1N4148W", footprint: "SOD-123", supplierPart: "C300", lcscClass: "Basic Part" }),
      makeComponent({ designator: "R5", kind: "resistor", value: "5.1k", footprint: "0402", supplierPart: "C999", lcscClass: "Extended Part", addIntoBom: false }),
    ],
  });

  const audit = auditBom(ir, dict);
  const item = (d: string) => audit.items.find((i) => i.designator === d);
  assert.deepEqual(item("R1")?.issues, ["EXTENDED_PART"]);
  assert.equal(item("R1")?.recommendation?.lcsc, "C100");
  assert.deepEqual(item("R3")?.issues, ["EXTENDED_PART"]);
  assert.equal(item("R3")?.recommendation, null); // 4.7k 只有非基础库候选
  assert.deepEqual(item("R4")?.issues, ["MISSING_VALUE"]);
  assert.equal(item("R4")?.recommendation, null);
  assert.deepEqual(item("U1")?.issues, ["MISSING_LCSC"]); // 没有编号就无法判断库类型，只报缺编号
  assert.deepEqual(item("C1")?.issues, []);
  assert.deepEqual(item("C2")?.issues, ["MISSING_LCSC"]);
  assert.equal(item("C2")?.recommendation?.lcsc, "C200");
  assert.equal(item("R5")?.included, false);

  assert.equal(audit.totals.componentCount, 8); // addIntoBom=false 的不计入
  assert.equal(audit.totals.missingLcsc, 2);
  assert.equal(audit.totals.missingValue, 1);
  assert.equal(audit.totals.extendedOrUnknown, 3);
  assert.equal(audit.totals.substitutableCount, 3);

  // R1/R2 同料号同去向合并为一组：换料费按「唯一扩展物料」只算一次
  assert.equal(audit.substitutionGroups.length, 2);
  const resGroup = audit.substitutionGroups.find((g) => g.toLcsc === "C100");
  assert.deepEqual(resGroup?.designators.sort(), ["R1", "R2"]);
  assert.equal(audit.totals.changeoverFeePerPart, 3);
  assert.equal(audit.totals.estimatedChangeoverSaving, 6);
  assert.ok(Math.abs(audit.totals.substituteMaterialCostPerBoard - 0.007) < 1e-9);

  assert.equal(bomIssueCount(audit), 6); // R1,R2,R3,R4,U1,C2 有至少一个问题；C1/D1 正常，R5 不在 BOM
});

test("仓库字典 data/jlc-basic-parts.json：可加载且 5.1k/4.7k/100nF 可命中", () => {
  const dict = loadDictionary();
  assert.ok(dict.parts.length >= 40);
  assert.ok(dict.assumptions.smtChangeoverFeePerPart > 0);

  const r51 = findSubstitute(dict, makeComponent({ designator: "R1", kind: "resistor", value: "5.1k", footprint: "0402" }));
  assert.equal(r51?.part.lcsc, "C25905");
  assert.equal(r51?.part.basic, true);

  const r47 = findSubstitute(dict, makeComponent({ designator: "R2", kind: "resistor", value: "4.7k", footprint: "0603" }));
  assert.equal(r47?.part.lcsc, "C23162");

  const c100 = findSubstitute(dict, makeComponent({ designator: "C1", kind: "capacitor", value: "100nF", footprint: "0402" }));
  assert.equal(c100?.part.lcsc, "C307331");
});

test("仓库字典已扩充到 150~300 条，全部经过官方核验且编号唯一", () => {
  const dict = loadDictionary();
  assert.ok(dict.parts.length >= 150 && dict.parts.length <= 300, `当前 ${dict.parts.length} 条`);
  assert.ok(dict.parts.every((p) => p.verified === true), "存在未核验条目");
  assert.equal(new Set(dict.parts.map((p) => p.lcsc.toUpperCase())).size, dict.parts.length, "存在重复立创编号");
  assert.ok(dict.parts.some((p) => p.kind === "resistor" && p.package === "1206"));
  assert.ok(dict.parts.some((p) => p.kind === "capacitor" && p.package === "0805"));
  assert.ok(dict.parts.some((p) => p.kind === "other"), "应包含 MOS/晶振等非阻容器件");
  assert.ok(dict.parts.some((p) => p.kind === "inductor"), "应包含磁珠/电感");
});

test("loadDictionary 默认路径基于模块位置，不依赖 process.cwd()（从临时目录调用）", () => {
  const previous = process.cwd();
  const temp = mkdtempSync(join(tmpdir(), "jlc-dict-cwd-"));
  try {
    process.chdir(temp);
    const dict = loadDictionary();
    assert.ok(dict.parts.length >= 40);
    const r51 = findSubstitute(dict, makeComponent({ designator: "R1", kind: "resistor", value: "5.1k", footprint: "0402" }));
    assert.equal(r51?.part.lcsc, "C25905");
  } finally {
    process.chdir(previous);
    rmSync(temp, { recursive: true, force: true });
  }
});
