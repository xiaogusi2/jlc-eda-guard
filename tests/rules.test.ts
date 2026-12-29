/** 6 条确定性排雷规则 + 规则工具函数的单元测试（纯内存 IR，不依赖 EDA）。 */
import test from "node:test";
import assert from "node:assert/strict";
import { ccPullDownRule } from "../src/rules/cc-pulldown.js";
import { i2cPullUpRule } from "../src/rules/i2c-pullup.js";
import { uartCrossoverRule } from "../src/rules/uart-crossover.js";
import { singleEndedNetRule } from "../src/rules/single-ended.js";
import { decouplingRule } from "../src/rules/decoupling.js";
import { nativeDrcRule } from "../src/rules/native-drc.js";
import { ALL_RULES, runRules, verdict } from "../src/rules/index.js";
import { i2cRole, isGroundNet, isPowerNet, parseResistance, uartDirection } from "../src/rules/util.js";
import { makeComponent, makeIR, makeNet, makePad, makePcbComponent, pin } from "./helpers.js";

test("规则工具：阻值解析、网络分类、I2C/UART 名称归一化", () => {
  assert.equal(parseResistance("5.1k"), 5100);
  assert.equal(parseResistance("5.1K"), 5100);
  assert.equal(parseResistance("4k7"), 4700);
  assert.equal(parseResistance("10kΩ"), 10000);
  assert.equal(parseResistance("5100"), 5100);
  assert.equal(parseResistance("abc"), null);
  assert.equal(parseResistance(""), null);

  assert.equal(isGroundNet("GND"), true);
  assert.equal(isGroundNet("AGND"), true);
  assert.equal(isGroundNet("VCC"), false);
  assert.equal(isPowerNet("VCC"), true);
  assert.equal(isPowerNet("3V3"), true);
  for (const rail of ["+3.3V", "3.3V", "+1.8V", "1.8V", "2.5V", "+2.5V", "3.0V", "1.2V", "24V", "+24V", "48V", "VDD_1V8", "VCC_3V3", "VCC_IN", "VBUS_OUT"]) {
    assert.equal(isPowerNet(rail), true, `${rail} 应识别为电源网络`);
  }
  for (const signal of ["V1", "5V_FLAG_ERR", "3V3_EN_MON", "UART_TX"]) {
    assert.equal(isPowerNet(signal), false, `${signal} 不应识别为电源网络`);
  }
  assert.equal(isPowerNet("GND"), false); // 地不是电源，避免 I2C 上拉接到地也算“有效上拉”
  assert.equal(isPowerNet("I2C_SDA"), false);

  assert.equal(i2cRole("I2C_SDA"), "SDA");
  assert.equal(i2cRole("SDA1"), "SDA");
  assert.equal(i2cRole("I2C_SCL"), "SCL");
  assert.equal(i2cRole("UART_TX"), null);
  assert.equal(uartDirection("TXD"), "TX");
  assert.equal(uartDirection("PA9_TX"), null); // 仅识别纯 TX/TXD 类命名
  assert.equal(uartDirection("RX"), "RX");
  assert.equal(uartDirection("GPIO"), null);
});

test("规则 1（CC 下拉）：CC1/CC2 各自独立 5.1k 下拉到地时放行", () => {
  const ir = makeIR({
    components: [
      makeComponent({ designator: "J1", kind: "connector", name: "TYPE-C" }),
      makeComponent({ designator: "R1", kind: "resistor", value: "5.1k" }),
      makeComponent({ designator: "R2", kind: "resistor", value: "5.1k" }),
    ],
    nets: [
      makeNet("CC1", [pin("J1", "A5", "CC1"), pin("R1", "1", "1")]),
      makeNet("CC2", [pin("J1", "B5", "CC2"), pin("R2", "1", "1")]),
      makeNet("GND", [pin("R1", "2", "2"), pin("R2", "2", "2")]),
    ],
  });
  assert.deepEqual(ccPullDownRule.run(ir), []);
});

test("规则 1（CC 下拉）：缺下拉、共用一颗电阻、阻值异常都要报", () => {
  // 缺 CC2 连接
  const missing = makeIR({
    components: [
      makeComponent({ designator: "J1", kind: "connector", name: "TYPE-C" }),
      makeComponent({ designator: "R1", kind: "resistor", value: "5.1k" }),
    ],
    nets: [
      makeNet("CC1", [pin("J1", "A5", "CC1"), pin("R1", "1", "1")]),
      makeNet("GND", [pin("R1", "2", "2")]),
    ],
  });
  const missingFindings = ccPullDownRule.run(missing);
  assert.equal(missingFindings.length, 1);
  assert.equal(missingFindings[0]?.severity, "error");
  assert.match(missingFindings[0]?.title ?? "", /CC2 未连接/);

  // CC1 与 CC2 短接后共用一颗下拉电阻
  const shared = makeIR({
    components: [
      makeComponent({ designator: "J1", kind: "connector", name: "TYPE-C" }),
      makeComponent({ designator: "R1", kind: "resistor", value: "5.1k" }),
    ],
    nets: [
      makeNet("CC_COMMON", [pin("J1", "A5", "CC1"), pin("J1", "B5", "CC2"), pin("R1", "1", "1")]),
      makeNet("GND", [pin("R1", "2", "2")]),
    ],
  });
  const sharedFindings = ccPullDownRule.run(shared);
  assert.ok(sharedFindings.some((f) => f.severity === "error" && /共用下拉电阻/.test(f.title)));
  assert.ok(sharedFindings.some((f) => /短接/.test(f.title)));

  // 阻值超出 5.1k ±15%
  const wrongValue = makeIR({
    components: [
      makeComponent({ designator: "J1", kind: "connector", name: "TYPE-C" }),
      makeComponent({ designator: "R1", kind: "resistor", value: "10k" }),
      makeComponent({ designator: "R2", kind: "resistor", value: "5.1k" }),
    ],
    nets: [
      makeNet("CC1", [pin("J1", "A5", "CC1"), pin("R1", "1", "1")]),
      makeNet("CC2", [pin("J1", "B5", "CC2"), pin("R2", "1", "1")]),
      makeNet("GND", [pin("R1", "2", "2"), pin("R2", "2", "2")]),
    ],
  });
  const wrongFindings = ccPullDownRule.run(wrongValue);
  assert.equal(wrongFindings.length, 1);
  assert.equal(wrongFindings[0]?.severity, "warn");
  assert.match(wrongFindings[0]?.message ?? "", /5\.1k/);
});

test("规则 2（I2C 上拉）：有效上拉放行，无上拉/接错电源报错", () => {
  const baseComponents = [
    makeComponent({ designator: "U1", kind: "ic", name: "MCU" }),
    makeComponent({ designator: "R1", kind: "resistor", value: "4.7k" }),
  ];
  const good = makeIR({
    components: baseComponents,
    nets: [
      makeNet("I2C_SDA", [pin("U1", "PB7", "PB7"), pin("R1", "1", "1")]),
      makeNet("VCC", [pin("R1", "2", "2"), pin("U1", "VDD", "VDD")]),
    ],
  });
  assert.deepEqual(i2cPullUpRule.run(good), []);

  const noPullup = makeIR({
    components: baseComponents,
    nets: [makeNet("I2C_SCL", [pin("U1", "PB6", "PB6"), pin("U1", "PB7", "PB7")]), makeNet("VCC", [pin("U1", "VDD", "VDD")])],
  });
  const noPullupFindings = i2cPullUpRule.run(noPullup);
  assert.equal(noPullupFindings.length, 1);
  assert.equal(noPullupFindings[0]?.severity, "error");
  assert.match(noPullupFindings[0]?.title ?? "", /无上拉/);

  // 电阻另一端接地：I2C 上拉未接电源（而不是把地当电源）
  const wrongRail = makeIR({
    components: baseComponents,
    nets: [
      makeNet("SDA", [pin("U1", "PB7", "PB7"), pin("R1", "1", "1")]),
      makeNet("GND", [pin("R1", "2", "2"), pin("U1", "VSS", "VSS")]),
    ],
  });
  const wrongFindings = i2cPullUpRule.run(wrongRail);
  assert.equal(wrongFindings.filter((f) => f.severity === "error").length, 1);
  assert.equal(wrongFindings[0]?.code, "I2C_PULLUP_TO_GROUND");
  assert.ok(wrongFindings.some((f) => /上拉接到了地/.test(f.title)));

  // 单端 SDA 不在此规则重复报（交给规则 4）
  const single = makeIR({ components: [], nets: [makeNet("SDA", [pin("U1", "PB7", "PB7")])] });
  assert.deepEqual(i2cPullUpRule.run(single), []);
});

test("规则 3（UART 交叉）：TX-TX 同向报错，TX-RX 放行，同名网络不受电源分类影响", () => {
  const components = [
    makeComponent({ designator: "U1", kind: "ic" }),
    makeComponent({ designator: "U2", kind: "ic" }),
  ];
  const sameDirection = makeIR({
    components,
    nets: [makeNet("UART_TX", [pin("U1", "1", "TXD"), pin("U2", "2", "TXD")])],
  });
  const findings = uartCrossoverRule.run(sameDirection);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.severity, "error");
  assert.deepEqual(findings[0]?.refs.pins, ["U1.1", "U2.2"]);

  const crossed = makeIR({
    components,
    nets: [makeNet("UART_TX", [pin("U1", "1", "TX"), pin("U2", "2", "RX")])],
  });
  assert.deepEqual(uartCrossoverRule.run(crossed), []);

  // 电源网络上的同名引脚不报（电源/地名称先排除）
  const powerNamed = makeIR({
    components,
    nets: [makeNet("VCC", [pin("U1", "1", "TX"), pin("U2", "2", "TX")])],
  });
  assert.deepEqual(uartCrossoverRule.run(powerNamed), []);
});

test("规则 4（单端/缺值）：孤立网络与缺参数阻容报警，电源网络与有值器件放行", () => {
  const ir = makeIR({
    components: [
      makeComponent({ designator: "U1", kind: "ic" }),
      makeComponent({ designator: "R1", kind: "resistor", value: "4.7k" }),
      makeComponent({ designator: "R2", kind: "resistor", value: "" }),
      makeComponent({ designator: "C1", kind: "capacitor", value: "" }),
      makeComponent({ designator: "L1", kind: "inductor", value: "2.2uH" }),
      makeComponent({ designator: "U2", kind: "ic", value: "" }), // IC 无值不报
    ],
    nets: [
      makeNet("ORPHAN", [pin("U1", "1", "PA1")]),
      makeNet("GND", [pin("U1", "2", "VSS")]), // 单引脚电源网络不报
      makeNet("OK_NET", [pin("R1", "1", "1"), pin("U1", "3", "PA2")]),
    ],
  });
  const findings = singleEndedNetRule.run(ir);
  const single = findings.filter((f) => /只连接了/.test(f.title));
  assert.equal(single.length, 1);
  assert.equal(single[0]?.severity, "warn");
  assert.match(single[0]?.title ?? "", /ORPHAN/);
  assert.deepEqual(single[0]?.refs.pins, ["U1.1"]);

  const missingValue = findings.filter((f) => /缺少参数值/.test(f.title));
  assert.deepEqual(missingValue.map((f) => f.refs.designators[0]).sort(), ["C1", "R2"]);
  assert.ok(missingValue.every((f) => f.severity === "warn"));
});

test("规则 5（去耦距离）：>8mm 报距离超限，≤8mm 放行，同网络无电容报缺失，地网络忽略", () => {
  const ir = makeIR({
    components: [
      makeComponent({ designator: "U1", kind: "ic" }),
      makeComponent({ designator: "U2", kind: "ic" }),
      makeComponent({ designator: "C1", kind: "capacitor", value: "100nF" }),
      makeComponent({ designator: "C2", kind: "capacitor", value: "100nF" }),
    ],
    nets: [],
    pcb: [
      makePcbComponent("U1", [
        makePad("u1v", "1", 0, 0, "VCC"),
        makePad("u1g", "2", 0, 5, "GND"),
        makePad("u1v2", "3", 100, 100, "VDD"),
      ]),
      makePcbComponent("U2", [makePad("u2v", "1", 0, 50, "VCC")]),
      makePcbComponent("C1", [
        makePad("c1v", "1", 5, 0, "VCC"),
        makePad("c1g", "2", 5, 2, "GND"),
      ]),
      makePcbComponent("C2", [makePad("c2v", "1", 100, 105, "VDD")]),
    ],
  });
  const findings = decouplingRule.run(ir);
  // U1.1 VCC → 最近 C1 5mm，放行；U2.1 VCC → 最近 C1 距离 √(5²+50²)≈50.25mm，报警
  const far = findings.filter((f) => /去耦电容过远/.test(f.title));
  assert.equal(far.length, 1);
  assert.equal(far[0]?.severity, "warn");
  assert.deepEqual(far[0]?.refs.pins, ["U2.1"]);
  assert.match(far[0]?.title ?? "", /U2/);
  assert.match(far[0]?.message ?? "", /U2 有 1 个 VCC 电源脚距最近电容 C1 超 8 mm/);
  const evidence = far[0]?.evidence as { distanceMm?: number; thresholdMm?: number; padCount?: number };
  assert.ok((evidence.distanceMm ?? 0) > 8);
  assert.equal(evidence.thresholdMm, 8);
  assert.equal(evidence.padCount, 1);
  // U1.3 VDD → C2 距离 5mm，放行；U1.2 GND 不是电源网络，不检查
  assert.ok(!findings.some((f) => f.code === "DECOUPLING_DISTANCE" && f.refs.pins.includes("U1.3")));
  assert.ok(!findings.some((f) => /GND/.test(f.title)));
});

test("规则 5（去耦距离）：同一 IC 同一电源网络的多个电源脚合并为 1 条警告", () => {
  const ir = makeIR({
    components: [
      makeComponent({ designator: "U4", kind: "ic" }),
      makeComponent({ designator: "C1", kind: "capacitor", value: "100nF" }),
    ],
    nets: [],
    pcb: [
      makePcbComponent("U4", [
        makePad("u4v1", "1", 10, 0, "3.3V"),
        makePad("u4v2", "2", 20, 0, "3.3V"),
        makePad("u4v3", "3", 30, 0, "3.3V"),
        makePad("u4v4", "4", 40, 0, "3.3V"),
        makePad("u4v5", "5", 51.68, 0, "3.3V"),
        makePad("u4g", "6", 0, 50, "GND"),
      ]),
      makePcbComponent("C1", [
        makePad("c1v", "1", 0, 0, "3.3V"),
        makePad("c1g", "2", 0, 2, "GND"),
      ]),
    ],
  });
  const findings = decouplingRule.run(ir);
  const far = findings.filter((f) => /去耦电容过远/.test(f.title));
  assert.equal(far.length, 1);
  assert.match(far[0]?.message ?? "", /U4 有 5 个 3\.3V 电源脚距最近电容 C1 超 8 mm，最远 51\.68 mm/);
  assert.deepEqual(far[0]?.refs.pins, ["U4.1", "U4.2", "U4.3", "U4.4", "U4.5"]);
  const evidence = far[0]?.evidence as { padCount?: number; maxDistanceMm?: number; thresholdMm?: number };
  assert.equal(evidence.padCount, 5);
  assert.equal(evidence.maxDistanceMm, 51.68);
  assert.equal(evidence.thresholdMm, 8);
});

test("规则 5（去耦距离）：同网络完全没有电容时报缺失", () => {
  const ir = makeIR({
    components: [
      makeComponent({ designator: "U1", kind: "ic" }),
      makeComponent({ designator: "C1", kind: "capacitor", value: "100nF" }),
    ],
    nets: [],
    pcb: [
      makePcbComponent("U1", [makePad("u1v", "1", 0, 0, "VCC")]),
      makePcbComponent("C1", [makePad("c1x", "1", 100, 100, "GND")]),
    ],
  });
  const findings = decouplingRule.run(ir);
  assert.equal(findings.length, 1);
  assert.match(findings[0]?.title ?? "", /无去耦电容/);
  assert.equal(findings[0]?.severity, "warn");
});

test("规则 6（官方 DRC 聚合）：原理图/PCB DRC 分级并关联位号与焊盘", () => {
  const ir = makeIR({});
  ir.nativeDrc = {
    schematic: [
      {
        page: "P1",
        pageUuid: "page-1",
        severity: "warn",
        rule: "ATTRMATCHCODE",
        rawType: "warn",
        designators: ["U1", "C1"],
        primitives: ["U1($1I1)", "C1($1I2)"],
      },
    ],
    pcb: [
      {
        severity: "error",
        rule: "No Connection",
        errorType: "Netlist Error",
        explanation: "Common: Common",
        position: { x: 25.4, y: 12.7 },
        designators: ["U1"],
        globalIndex: "g1",
        obj1: "p1",
        obj1Type: "Pad",
        obj2: "Common",
        obj2Type: "Common",
        padRef: { designator: "U1", padNumber: "1", net: "VCC" },
        padRef2: null,
      },
      {
        severity: "warn",
        rule: "Clearance",
        errorType: "Clearance",
        explanation: "too close",
        position: { x: 1, y: 2 },
        designators: [],
        globalIndex: "g2",
        obj1: "",
        obj1Type: "",
        obj2: "",
        obj2Type: "",
        padRef: null,
        padRef2: null,
      },
    ],
    pcbState: "failed",
    warnings: [],
  };
  const findings = nativeDrcRule.run(ir);
  assert.equal(findings.length, 3);
  const sch = findings.find((f) => f.evidence.source === "schematic");
  assert.ok(sch);
  assert.equal(sch.severity, "warn");
  assert.deepEqual(sch.refs.designators, ["U1", "C1"]);
  const pcbNetlist = findings.find((f) => f.evidence.errorType === "Netlist Error");
  assert.ok(pcbNetlist);
  assert.equal(pcbNetlist.severity, "error");
  assert.match(pcbNetlist.message, /焊盘 U1\.1，网络 VCC/);
  assert.match(pcbNetlist.message, /坐标 \(25\.40, 12\.70\) mm/);
  assert.ok(!pcbNetlist.message.includes("Common"));
  const clearance = findings.find((f) => f.evidence.errorType === "Clearance");
  assert.equal(clearance?.severity, "warn");
});

test("规则引擎：6 条规则全部注册，排序与结论判定稳定", () => {
  assert.deepEqual(
    ALL_RULES.map((r) => r.id),
    ["CC_PULLDOWN", "I2C_PULLUP", "UART_CROSSOVER", "SINGLE_ENDED_NET", "DECOUPLING_DISTANCE", "NATIVE_DRC"],
  );
  const ir = makeIR({
    components: [
      makeComponent({ designator: "J1", kind: "connector", name: "TYPE-C" }),
      makeComponent({ designator: "R1", kind: "resistor", value: "" }),
    ],
    nets: [makeNet("CC1", [pin("J1", "A5", "CC1"), pin("R1", "1", "1")]), makeNet("GND", [pin("R1", "2", "2")])],
  });
  const run = runRules(ir);
  assert.ok(run.counts.error > 0);
  assert.ok(run.counts.warn > 0);
  assert.equal(verdict(run.counts), "fail");
  assert.equal(verdict({ error: 0, warn: 1, info: 0 }), "warn");
  assert.equal(verdict({ error: 0, warn: 0, info: 0 }), "pass");
  const severities = run.findings.map((f) => f.severity);
  assert.equal(severities.filter((s) => s === "error").length, 1);
  assert.equal(severities.filter((s) => s === "warn").length, 2);
  assert.equal(severities[0], "error"); // error 稳定排在最前
});

test("规则 1 边界：串联 0Ω / ESD 保护 / CC1-CC2 跨接 / 多引脚器件不误报 error", () => {
  // CC1 上串 0Ω，CC2 正常下拉：CC1 只给 info，不报缺下拉 error
  const series = makeIR({
    components: [
      makeComponent({ designator: "J1", kind: "connector", name: "TYPE-C" }),
      makeComponent({ designator: "R1", kind: "resistor", value: "0" }),
      makeComponent({ designator: "R2", kind: "resistor", value: "5.1k" }),
    ],
    nets: [
      makeNet("CC1", [pin("J1", "A5", "CC1"), pin("R1", "1", "1")]),
      makeNet("CC1_SERIES", [pin("R1", "2", "2")]),
      makeNet("CC2", [pin("J1", "B5", "CC2"), pin("R2", "1", "1")]),
      makeNet("GND", [pin("R2", "2", "2")]),
    ],
  });
  const seriesFindings = ccPullDownRule.run(series);
  assert.equal(seriesFindings.filter((f) => f.severity === "error").length, 0);
  const seriesInfo = seriesFindings.find((f) => f.code === "CC_PULLDOWN_SERIES");
  assert.ok(seriesInfo);
  assert.equal(seriesInfo?.evidence["channel"], "CC1");
  assert.equal((seriesInfo?.evidence["candidates"] as Array<{ status: string }>)[0]?.status, "series");

  // CC1 上有 ESD 二极管 + 正确 5.1k 下拉：放行
  const withEsd = makeIR({
    components: [
      makeComponent({ designator: "J1", kind: "connector", name: "TYPE-C" }),
      makeComponent({ designator: "R1", kind: "resistor", value: "5.1k" }),
      makeComponent({ designator: "R2", kind: "resistor", value: "5.1k" }),
      makeComponent({ designator: "D1", kind: "diode", name: "ESD" }),
    ],
    nets: [
      makeNet("CC1", [pin("J1", "A5", "CC1"), pin("R1", "1", "1"), pin("D1", "1", "1")]),
      makeNet("CC2", [pin("J1", "B5", "CC2"), pin("R2", "1", "1")]),
      makeNet("GND", [pin("R1", "2", "2"), pin("R2", "2", "2"), pin("D1", "2", "2")]),
    ],
  });
  assert.deepEqual(ccPullDownRule.run(withEsd), []);

  // CC1/CC2 同网（无下拉也必须报短接）
  const shorted = makeIR({
    components: [makeComponent({ designator: "J1", kind: "connector", name: "TYPE-C" })],
    nets: [makeNet("CC_COMMON", [pin("J1", "A5", "CC1"), pin("J1", "B5", "CC2")])],
  });
  const shortFindings = ccPullDownRule.run(shorted);
  assert.ok(shortFindings.some((f) => f.severity === "error" && f.code === "CC_SHORT"));
  assert.ok(shortFindings.some((f) => /短接/.test(f.title)));

  // 电阻跨接 CC1 与 CC2（无到地电阻）：不能把跨接当有效下拉
  const bridge = makeIR({
    components: [
      makeComponent({ designator: "J1", kind: "connector", name: "TYPE-C" }),
      makeComponent({ designator: "R1", kind: "resistor", value: "5.1k" }),
    ],
    nets: [
      makeNet("CC1", [pin("J1", "A5", "CC1"), pin("R1", "1", "1")]),
      makeNet("CC2", [pin("J1", "B5", "CC2"), pin("R1", "2", "2")]),
    ],
  });
  const bridgeFindings = ccPullDownRule.run(bridge);
  assert.equal(bridgeFindings.filter((f) => f.severity === "error").length, 1);
  assert.equal(bridgeFindings.filter((f) => f.code === "CC_PULLDOWN_BRIDGE").length, 1);

  // 电阻一端接 CC、另一端悬空（只有一个网络）：真实错误，报 error
  const dangling = makeIR({
    components: [
      makeComponent({ designator: "J1", kind: "connector", name: "TYPE-C" }),
      makeComponent({ designator: "R1", kind: "resistor", value: "5.1k" }),
      makeComponent({ designator: "R2", kind: "resistor", value: "5.1k" }),
    ],
    nets: [
      makeNet("CC1", [pin("J1", "A5", "CC1"), pin("R1", "1", "1")]),
      makeNet("CC2", [pin("J1", "B5", "CC2"), pin("R2", "1", "1")]),
      makeNet("GND", [pin("R2", "2", "2")]),
    ],
  });
  const danglingFindings = ccPullDownRule.run(dangling);
  assert.equal(danglingFindings.filter((f) => f.severity === "error").length, 1);
  assert.equal(danglingFindings.filter((f) => f.code === "CC_PULLDOWN_UNCONNECTED").length, 1);

  // 多引脚器件（3 个网络）无法确定两端拓扑：info UNKNOWN，不报 error
  const multiPin = makeIR({
    components: [
      makeComponent({ designator: "J1", kind: "connector", name: "TYPE-C" }),
      makeComponent({ designator: "R1", kind: "resistor", value: "5.1k" }),
      makeComponent({ designator: "R2", kind: "resistor", value: "5.1k" }),
    ],
    nets: [
      makeNet("CC1", [pin("J1", "A5", "CC1"), pin("R1", "1", "1")]),
      makeNet("CC2", [pin("J1", "B5", "CC2"), pin("R2", "1", "1")]),
      makeNet("GND", [pin("R1", "2", "2"), pin("R2", "2", "2")]),
      makeNet("SIG", [pin("R1", "3", "3")]),
    ],
  });
  const multiFindings = ccPullDownRule.run(multiPin);
  assert.equal(multiFindings.filter((f) => f.severity === "error").length, 0);
  assert.ok(multiFindings.some((f) => f.code === "CC_PULLDOWN_UNKNOWN"));
});

test("规则 2 边界：串联/终端电阻不算上拉；仅 SDA 上拉而 SCL 没上拉要报；跨电源域各自上拉放行", () => {
  // SDA 上只有串联电阻（另一端是信号网）
  const series = makeIR({
    components: [
      makeComponent({ designator: "U1", kind: "ic", name: "MCU" }),
      makeComponent({ designator: "R1", kind: "resistor", value: "4.7k" }),
    ],
    nets: [
      makeNet("I2C_SDA", [pin("U1", "1", "SDA"), pin("R1", "1", "1")]),
      makeNet("SDA_TO_LEVEL", [pin("R1", "2", "2")]),
    ],
  });
  const seriesFindings = i2cPullUpRule.run(series);
  assert.equal(seriesFindings.filter((f) => f.severity === "error").length, 1);
  assert.ok(seriesFindings.some((f) => f.code === "I2C_MISSING_PULLUP" && f.severity === "error"));

  // 串联电阻另一端网络经另一颗电阻上拉到电源：有效上拉，放行
  const seriesThenPullup = makeIR({
    components: [
      makeComponent({ designator: "U1", kind: "ic", name: "MCU" }),
      makeComponent({ designator: "R1", kind: "resistor", value: "100" }),
      makeComponent({ designator: "R2", kind: "resistor", value: "4.7k" }),
    ],
    nets: [
      makeNet("I2C_SDA", [pin("U1", "1", "SDA"), pin("R1", "1", "1")]),
      makeNet("SDA_PROTECTED", [pin("R1", "2", "2"), pin("R2", "1", "1")]),
      makeNet("VCC", [pin("R2", "2", "2")]),
    ],
  });
  assert.equal(i2cPullUpRule.run(seriesThenPullup).filter((f) => f.severity === "error").length, 0);

  // SDA 有上拉，SCL 没有
  const half = makeIR({
    components: [
      makeComponent({ designator: "U1", kind: "ic", name: "MCU" }),
      makeComponent({ designator: "U2", kind: "ic", name: "SENSOR" }),
      makeComponent({ designator: "R1", kind: "resistor", value: "4.7k" }),
    ],
    nets: [
      makeNet("I2C_SDA", [pin("U1", "1", "SDA"), pin("U2", "1", "SDA"), pin("R1", "1", "1")]),
      makeNet("I2C_SCL", [pin("U1", "2", "SCL"), pin("U2", "2", "SCL")]),
      makeNet("VCC", [pin("R1", "2", "2")]),
    ],
  });
  const halfFindings = i2cPullUpRule.run(half);
  assert.equal(halfFindings.length, 1);
  assert.equal(halfFindings[0]?.code, "I2C_MISSING_PULLUP");
  assert.equal(halfFindings[0]?.evidence["net"], "I2C_SCL");

  // 跨电源域：SDA→VCC，SCL→VDD，各自有效上拉，放行
  const crossDomain = makeIR({
    components: [
      makeComponent({ designator: "U1", kind: "ic", name: "MCU" }),
      makeComponent({ designator: "R1", kind: "resistor", value: "4.7k" }),
      makeComponent({ designator: "R2", kind: "resistor", value: "4.7k" }),
    ],
    nets: [
      makeNet("I2C_SDA", [pin("U1", "1", "SDA"), pin("R1", "1", "1")]),
      makeNet("VCC", [pin("R1", "2", "2")]),
      makeNet("I2C_SCL", [pin("U1", "2", "SCL"), pin("R2", "1", "1")]),
      makeNet("VDD", [pin("R2", "2", "2")]),
    ],
  });
  assert.deepEqual(i2cPullUpRule.run(crossDomain), []);
});

test("规则 1（CC 下拉）：CC 直连常见 PD/内置 Rd 芯片时降级 info 并带 CC_PD_IC_INTEGRATED", () => {
  const chips = [
    { name: "CH224K", device: "CH224K" },
    { name: "FUSB302B", device: "FUSB302BMPX" },
    { name: "TPS65987DDH", device: "TPS65987" },
    { name: "CYPD3177", device: "CYPD3177-24LQXQ" },
  ];
  for (const chip of chips) {
    const ir = makeIR({
      components: [
        makeComponent({ designator: "J1", kind: "connector", name: "TYPE-C" }),
        makeComponent({ designator: "U1", kind: "ic", name: chip.name, value: chip.name, device: chip.device }),
      ],
      nets: [
        makeNet("CC1", [pin("J1", "A5", "CC1"), pin("U1", "1", "CC1")]),
        makeNet("CC2", [pin("J1", "B5", "CC2"), pin("U1", "2", "CC2")]),
      ],
    });
    const findings = ccPullDownRule.run(ir);
    const info = findings.filter((f) => f.code === "CC_PD_IC_INTEGRATED");
    assert.equal(info.length, 2, `${chip.name} 应给出两路 CC 的 info`);
    assert.ok(info.every((f) => f.severity === "info"));
    assert.ok(info.every((f) => /可能由 PD 芯片内部集成 Rd 下拉，请对照手册确认/.test(f.message)));
    assert.equal(findings.some((f) => f.code === "CC_MISSING_PULLDOWN" && f.severity === "error"), false);
  }

  // 非 PD 芯片仍然报 error
  const nonPd = makeIR({
    components: [
      makeComponent({ designator: "J1", kind: "connector", name: "TYPE-C" }),
      makeComponent({ designator: "U1", kind: "ic", name: "STM32F103" }),
    ],
    nets: [
      makeNet("CC1", [pin("J1", "A5", "CC1"), pin("U1", "1", "PA0")]),
      makeNet("CC2", [pin("J1", "B5", "CC2"), pin("U1", "2", "PA1")]),
    ],
  });
  const errs = ccPullDownRule.run(nonPd);
  assert.equal(errs.filter((f) => f.code === "CC_MISSING_PULLDOWN" && f.severity === "error").length, 2);
});

test("规则 2（I2C 上拉）：屏幕/外接模块命名无上拉降级 warn，标准命名仍为 error", () => {
  for (const netName of ["LCD_SCL", "OLED_SDA", "TFT_SCL", "DISP_SCL", "SPI_SCL", "MY_LCD_SDA"]) {
    const ir = makeIR({
      components: [makeComponent({ designator: "U1", kind: "ic", name: "MCU" })],
      nets: [makeNet(netName, [pin("U1", "1", "SCL"), pin("U1", "2", "SDA")])],
    });
    const findings = i2cPullUpRule.run(ir);
    assert.equal(findings.length, 1, `${netName} 应有一项提示`);
    assert.equal(findings[0]?.severity, "warn", `${netName} 应降级为 warn`);
    assert.equal(findings[0]?.code, "I2C_MISSING_PULLUP");
    assert.ok(findings[0]?.message.includes("疑似屏幕/外接模块接口，请确认是 SPI 还是由模块侧上拉"));
  }
  for (const netName of ["I2C_SDA", "I2C1_SCL", "SCL", "SDA"]) {
    const ir = makeIR({
      components: [makeComponent({ designator: "U1", kind: "ic", name: "MCU" })],
      nets: [makeNet(netName, [pin("U1", "1", "SCL"), pin("U1", "2", "SDA")])],
    });
    const findings = i2cPullUpRule.run(ir);
    assert.equal(findings.length, 1);
    assert.equal(findings[0]?.severity, "error", `${netName} 仍应严格报 error`);
  }
  // 屏幕命名但已有有效上拉：不告警
  const pulled = makeIR({
    components: [
      makeComponent({ designator: "U1", kind: "ic", name: "MCU" }),
      makeComponent({ designator: "R1", kind: "resistor", value: "4.7k" }),
    ],
    nets: [
      makeNet("LCD_SCL", [pin("U1", "1", "SCL"), pin("R1", "1", "1")]),
      makeNet("VCC", [pin("R1", "2", "2")]),
    ],
  });
  assert.equal(i2cPullUpRule.run(pulled).length, 0);
});
