/** ProjectIR 提取后置计算：单位换算、位号/图页归位、焊盘引用解析、DRC 级别归类。 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildProjectIR, type NetlistFile, type RawExtraction } from "../src/eprj3/ir-extractor.js";

function rawFixture(): RawExtraction {
  return {
    project: { friendlyName: "测试工程", name: "raw", uuid: "proj-1" },
    pages: [
      {
        name: "P1",
        uuid: "page-1",
        designators: ["U1", "C1", "U1"],
        drc: [
          { type: "warn", rule: "ATTRMATCHCODE", primitives: [{ name: "U1($1I1)" }, { name: "C1($1I2)" }] },
          { type: "error", rule: "FLAGTONET", primitives: [{ name: "VCC_IN($1I3)" }] },
        ],
        drcError: null,
      },
      { name: "P2", uuid: "page-2", designators: ["R1"], drc: [], drcError: null },
    ],
    files: { netlist: true, bom: true },
    pcb: {
      name: "PCB1",
      uuid: "pcb-1",
      components: [
        {
          designator: "U1",
          name: "U1",
          layer: 1,
          x: 1000,
          y: 2000,
          rotation: 90,
          pads: [
            { primitiveId: "p1", padNumber: "1", x: 1000, y: 2000, net: "VCC" },
            { primitiveId: "p2", padNumber: "2", x: 1200, y: 2000, net: "GND" },
          ],
        },
        {
          designator: "C1",
          name: "C1",
          layer: 1,
          x: 500,
          y: 500,
          rotation: 0,
          pads: [{ primitiveId: "p3", padNumber: "1", x: 500, y: 500, net: "VCC" }],
        },
      ],
      drc: {
        state: "failed",
        totalCount: 2,
        violations: [
          {
            ruleName: "No Connection",
            errorType: "Netlist Error",
            explanation: "net mismatch",
            position: { x: 1000, y: 500 },
            globalIndex: "g1",
            obj1: "p1",
            obj1Type: "Pad",
            obj2: "",
            obj2Type: "",
          },
          {
            ruleName: "Clearance",
            errorType: "Warning",
            explanation: "too close",
            position: { x: 0, y: 0 },
            globalIndex: "g2",
            obj1: "unknown-id",
            obj1Type: "Pad",
          },
        ],
      },
    },
    warnings: [],
  };
}

function netlistFixture(): NetlistFile {
  return {
    components: {
      idU1: {
        props: {
          Designator: "U1",
          Name: "STM32",
          DeviceName: "STM32F103",
          Value: "",
          FootprintName: "LQFP-48",
          "Supplier Part": " C8734 ",
          "Manufacturer Part": "STM32F103C8T6",
          "Manufacturer": "ST",
          "JLCPCB Part Class": "Extended Part",
          "Add into BOM": "Yes",
          "Convert to PCB": "Yes",
        },
        pinInfoMap: {
          "1": { name: "VDD", number: "1", net: "VCC" },
          "2": { name: "GND", number: "2", net: "GND" },
          "99": { name: "NC", number: "99", net: "" },
        },
      },
      idC1: {
        props: {
          Designator: "C1",
          Name: "={Manufacturer Part}",
          DeviceName: "100nF",
          Value: "100nF",
          FootprintName: "C0402",
          "Add into BOM": "Yes",
        },
        pinInfoMap: {
          "1": { name: "1", number: "1", net: "VCC" },
          "2": { name: "2", number: "2", net: "GND" },
        },
      },
      idR1: {
        props: {
          Designator: "R1",
          DeviceName: "R0402",
          Value: "4.7k",
          FootprintName: "R0402",
          "Add into BOM": "Yes",
        },
        pinInfoMap: {
          "1": { name: "1", number: "1", net: "SDA" },
          "2": { name: "2", number: "2", net: "VCC" },
        },
      },
      idNoDesignator: {
        props: { Designator: "  ", Name: "orphan" },
        pinInfoMap: {},
      },
    },
  };
}

test("buildProjectIR：器件字段、图页归位、排序与类型推断", () => {
  const ir = buildProjectIR("C:/x/test.eprj3", rawFixture(), netlistFixture());

  // 3 条有位号的器件，缺位号记录被忽略并给出告警
  assert.equal(ir.components.length, 3);
  assert.deepEqual(ir.components.map((c) => c.designator), ["C1", "R1", "U1"]);
  assert.ok(ir.nativeDrc.warnings.some((w) => w.includes("缺少位号")));

  const u1 = ir.components.find((c) => c.designator === "U1");
  assert.ok(u1);
  assert.equal(u1.value, "");
  assert.equal(u1.footprint, "LQFP-48");
  assert.equal(u1.supplierPart, "C8734");
  assert.equal(u1.lcscClass, "Extended Part");
  assert.equal(u1.page, "P1");
  assert.equal(u1.kind, "ic");
  assert.equal(u1.addIntoBom, true);
  assert.equal(u1.convertToPcb, true);

  const r1 = ir.components.find((c) => c.designator === "R1");
  assert.equal(r1?.page, "P2");
  assert.equal(r1?.kind, "resistor");
  assert.equal(r1?.addIntoBom, true);
  assert.equal(r1?.convertToPcb, false); // 缺省按否

  const c1 = ir.components.find((c) => c.designator === "C1");
  assert.equal(c1?.kind, "capacitor");
  assert.equal(c1?.name, "={Manufacturer Part}");
});

test("buildProjectIR：网络按网络名聚合，引脚号/引脚名取自网表，空网络被跳过", () => {
  const ir = buildProjectIR("C:/x/test.eprj3", rawFixture(), netlistFixture());
  assert.deepEqual(ir.nets.map((n) => n.name), ["GND", "SDA", "VCC"]);
  const vcc = ir.nets.find((n) => n.name === "VCC");
  assert.ok(vcc);
  assert.deepEqual(
    vcc.connections.map((p) => `${p.ref}:${p.pinName}`),
    ["C1.1:1", "R1.2:2", "U1.1:VDD"],
  );
  // NC 引脚 net 为空串，不进入任何网络
  assert.ok(!ir.nets.some((n) => n.name === ""));
});

test("buildProjectIR：PCB 坐标 mil→mm 并按位号排序", () => {
  const ir = buildProjectIR("C:/x/test.eprj3", rawFixture(), netlistFixture());
  assert.deepEqual(ir.pcb.components.map((c) => c.designator), ["C1", "U1"]);
  const u1 = ir.pcb.components.find((c) => c.designator === "U1");
  assert.ok(u1);
  assert.equal(u1.x, 25.4);
  assert.equal(u1.y, 50.8);
  assert.equal(u1.rotation, 90);
  assert.equal(u1.pads[0]?.x, 25.4);
  assert.equal(u1.pads[0]?.y, 50.8);
  assert.equal(u1.pads[1]?.x, 30.48);
});

test("buildProjectIR：PCB DRC 焊盘引用解析、坐标换算与级别归类", () => {
  const ir = buildProjectIR("C:/x/test.eprj3", rawFixture(), netlistFixture());
  assert.equal(ir.nativeDrc.pcbState, "failed");
  const netlistError = ir.nativeDrc.pcb.find((v) => v.errorType === "Netlist Error");
  assert.ok(netlistError);
  assert.equal(netlistError.severity, "error");
  assert.deepEqual(netlistError.position, { x: 25.4, y: 12.7 });
  assert.deepEqual(netlistError.padRef, { designator: "U1", padNumber: "1", net: "VCC" });
  assert.deepEqual(netlistError.designators, ["U1"]);

  const warning = ir.nativeDrc.pcb.find((v) => v.errorType === "Warning");
  assert.ok(warning);
  assert.equal(warning.severity, "warn");
  assert.equal(warning.padRef, null);
  assert.deepEqual(warning.designators, []);
});

test("buildProjectIR：原理图 DRC 从图元名解析位号，网络标识不当作器件", () => {
  const ir = buildProjectIR("C:/x/test.eprj3", rawFixture(), netlistFixture());
  const sch = ir.nativeDrc.schematic;
  assert.equal(sch.length, 2);
  const attr = sch.find((s) => s.rule === "ATTRMATCHCODE");
  assert.ok(attr);
  assert.equal(attr.page, "P1");
  assert.equal(attr.severity, "warn");
  assert.deepEqual(attr.designators, ["U1", "C1"]);
  const flag = sch.find((s) => s.rule === "FLAGTONET");
  assert.ok(flag);
  assert.equal(flag.severity, "error");
  assert.deepEqual(flag.designators, []);
  assert.deepEqual(flag.primitives, ["VCC_IN($1I3)"]);
});

test("buildProjectIR：无 PCB 时 projectMeta.pcb 为 null 且 boards 为空", () => {
  const raw = { ...rawFixture(), pcb: null };
  const ir = buildProjectIR("C:/x/test.eprj3", raw, netlistFixture());
  assert.equal(ir.projectMeta.pcb, null);
  assert.deepEqual(ir.projectMeta.boards, []);
  assert.deepEqual(ir.pcb.components, []);
  assert.deepEqual(ir.nativeDrc.pcb, []);
  assert.equal(ir.nativeDrc.pcbState, "unknown");
});
