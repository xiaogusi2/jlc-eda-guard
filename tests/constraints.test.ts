/** 安全修改护栏（constraints）与快照逻辑的单元测试。 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SAFETY_GUARDRAILS,
  assertOwnedSession,
  assertSafeEcoPlan,
  isOwnedSessionId,
  isProtectedSessionId,
  pcbSyncAllowed,
  validateEcoPlan,
} from "../src/core/constraints.js";
import type { EcoPatch, EcoPlan } from "../src/eco/types.js";
import { applyEcoPlan, createSnapshot } from "../src/eco/apply.js";
import { buildEcoPlan } from "../src/eco/planner.js";
import { auditBom } from "../src/bom/audit.js";
import { runRules } from "../src/rules/index.js";
import { makeComponent, makeIR, makeNet, pin } from "./helpers.js";

function planWith(patches: EcoPatch[]): EcoPlan {
  return {
    schemaVersion: 1,
    projectPath: "C:/x/project.eprj3",
    createdAt: "2026-01-01T00:00:00.000Z",
    patches,
    summary: { total: patches.length, byKind: {} },
  };
}

const IR = makeIR({
  components: [
    makeComponent({ designator: "J1", kind: "connector" }),
    makeComponent({ designator: "R1", kind: "resistor", value: "4.7k" }),
  ],
  nets: [
    makeNet("I2C_SDA", [pin("J1", "SBU1", "SBU1"), pin("R1", "1", "1")]),
    makeNet("VCC", [pin("R1", "2", "2")]),
    makeNet("GND", [pin("J1", "A1", "GND")]),
  ],
});

function validPatches(): EcoPatch[] {
  return [
    {
      id: "p1",
      kind: "set-value",
      target: "R1",
      title: "补值",
      detail: "",
      fixExpectation: "",
      params: { designator: "R1", Value: "5.1k", Name: "5.1k" },
    },
    {
      id: "p2",
      kind: "set-lcsc",
      target: "R1",
      title: "平替",
      detail: "",
      fixExpectation: "",
      params: {
        designator: "R1",
        "Supplier Part": "C25905",
        "LCSC Part Name": "0402 5.1kΩ ±1% 厚膜电阻",
        "JLCPCB Part Class": "Basic Part",
      },
    },
    {
      id: "p3",
      kind: "add-cc-pulldown",
      target: "J1.CC2",
      title: "补 CC 下拉",
      detail: "",
      fixExpectation: "",
      params: {
        connector: "J1",
        pinName: "CC2",
        value: "5.1k",
        flagType: "Ground",
        powerNet: "GND",
        net: "CC2",
        deviceName: "0402",
        lcsc: "C25905",
        lcscName: "0402 5.1kΩ ±1% 厚膜电阻",
        anchorX: -40,
        anchorY: -30,
      },
    },
    {
      id: "p4",
      kind: "add-i2c-pullup",
      target: "I2C_SDA",
      title: "补 I2C 上拉",
      detail: "",
      fixExpectation: "",
      params: {
        connector: "J1",
        pinName: "SBU1",
        value: "4.7k",
        flagType: "Power",
        powerNet: "VCC",
        net: "I2C_SDA",
        deviceName: "0402",
        lcsc: "C25900",
        lcscName: "0402 4.7kΩ ±1% 厚膜电阻",
        anchorX: -40,
        anchorY: -30,
      },
    },
  ];
}

test("护栏清单与报告共用同一份定义（5 条不可动项）", () => {
  assert.deepEqual(
    SAFETY_GUARDRAILS.map((g) => g.id),
    ["snapshot-before-write", "copy-only", "pcb-consistency", "session-ownership", "verified-ids"],
  );
  for (const g of SAFETY_GUARDRAILS) {
    assert.ok(g.title.length > 0 && g.detail.length > 0);
  }
});

test("validateEcoPlan：合法计划通过；未知类型、缺参数、非法立创编号、目标不存在都被拒绝", () => {
  assert.deepEqual(validateEcoPlan(planWith(validPatches()), IR), { ok: true, errors: [] });

  // 未知补丁类型
  const unknownKind = validateEcoPlan(
    planWith([{ id: "x", kind: "delete-component", target: "R1", title: "", detail: "", fixExpectation: "", params: {} } as unknown as EcoPatch]),
    IR,
  );
  assert.equal(unknownKind.ok, false);
  assert.ok(unknownKind.errors.some((e) => /白名单/.test(e)));

  // set-value 缺 value
  const noValue = validateEcoPlan(
    planWith([{ id: "p1", kind: "set-value", target: "R1", title: "", detail: "", fixExpectation: "", params: {} }]),
    IR,
  );
  assert.ok(noValue.errors.some((e) => /缺少 params.Value/.test(e)));

  // 非法立创编号
  const badLcsc = validateEcoPlan(
    planWith([
      {
        id: "p2",
        kind: "set-lcsc",
        target: "R1",
        title: "",
        detail: "",
        fixExpectation: "",
        params: { designator: "R1", "Supplier Part": "X23186" },
      },
    ]),
    IR,
  );
  assert.ok(badLcsc.errors.some((e) => /合法的立创编号/.test(e)));

  // 目标器件不在 ProjectIR
  const missingTarget = validateEcoPlan(
    planWith([{ id: "p9", kind: "set-value", target: "R404", title: "", detail: "", fixExpectation: "", params: { value: "1k" } }]),
    IR,
  );
  assert.ok(missingTarget.errors.some((e) => /不在 ProjectIR/.test(e)));

  // CC 下拉目标/地网络约束
  const badCc = validateEcoPlan(
    planWith([
      {
        id: "p3",
        kind: "add-cc-pulldown",
        target: "J1.CC9",
        title: "",
        detail: "",
        fixExpectation: "",
        params: { connector: "J1", pinName: "CC9", net: "CC9", powerNet: "VCC", lcsc: "C25905" },
      },
    ]),
    IR,
  );
  assert.ok(badCc.errors.some((e) => /目标必须是/.test(e)));
  assert.ok(badCc.errors.some((e) => /地网络/.test(e)));

  // I2C 上拉网络必须在 IR 中存在
  const badI2c = validateEcoPlan(
    planWith([
      {
        id: "p4",
        kind: "add-i2c-pullup",
        target: "SDA2",
        title: "",
        detail: "",
        fixExpectation: "",
        params: { connector: "J1", pinName: "SBU1", net: "SDA2", powerNet: "VCC", lcsc: "C25900" },
      },
    ]),
    IR,
  );
  assert.ok(badI2c.errors.some((e) => /不在 ProjectIR/.test(e)));

  // 重复 id
  const dup = validateEcoPlan(planWith([validPatches()[0] as EcoPatch, validPatches()[0] as EcoPatch]), IR);
  assert.ok(dup.errors.some((e) => /id 重复/.test(e)));
});

test("planner 产物能通过同一份安全护栏校验（防止字段结构漂移）", () => {
  const ir = makeIR({
    components: [
      makeComponent({ designator: "J1", kind: "connector", name: "TYPE-C", supplierPart: "C1", lcscClass: "Basic Part" }),
      makeComponent({ designator: "U1", kind: "ic", name: "MCU", supplierPart: "C2", lcscClass: "Basic Part" }),
      makeComponent({ designator: "R1", kind: "resistor", value: "5.1k", supplierPart: "C3", lcscClass: "Basic Part" }),
    ],
    nets: [
      makeNet("CC1", [pin("J1", "A5", "CC1"), pin("R1", "1", "1")]),
      makeNet("GND", [pin("R1", "2", "2")]),
      makeNet("I2C_SDA", [pin("J1", "A8", "SBU1"), pin("U1", "1", "SDA")]),
      makeNet("VCC", [pin("J1", "A4", "VBUS"), pin("U1", "VDD", "VDD")]),
    ],
  });
  const run = runRules(ir);
  const audit = auditBom(ir);
  const plan = buildEcoPlan(ir, audit, run, { projectPath: "C:/x/project.eprj3", includeCircuitRepair: true });
  assert.ok(plan.patches.some((p) => p.kind === "add-cc-pulldown"), "应生成 CC2 下拉补丁");
  assert.ok(plan.patches.some((p) => p.kind === "add-i2c-pullup"), "应生成 I2C_SDA 上拉补丁");
  const result = validateEcoPlan(plan, ir);
  assert.equal(result.ok, true, result.errors.join("; "));
});

test("assertSafeEcoPlan：校验失败直接抛错，错误信息带护栏标识", () => {
  const bad = planWith([
    { id: "p1", kind: "set-value", target: "R404", title: "", detail: "", fixExpectation: "", params: { value: "1k" } },
  ]);
  assert.throws(() => assertSafeEcoPlan(bad, IR), /ECO 安全护栏拒绝执行/);
  assert.doesNotThrow(() => assertSafeEcoPlan(planWith(validPatches()), IR));
});

test("pcbSyncAllowed：PCB 原生 DRC 有 Netlist Error/Import Changes 时禁止自动同步", () => {
  const clean = makeIR({});
  assert.equal(pcbSyncAllowed(clean), true);

  const netlistError = makeIR({});
  netlistError.nativeDrc.pcb = [
    {
      severity: "error",
      rule: "No Connection",
      errorType: "Netlist Error",
      explanation: "",
      position: { x: 0, y: 0 },
      designators: [],
      globalIndex: "",
      obj1: "",
      obj1Type: "",
      obj2: "",
      obj2Type: "",
      padRef: null,
      padRef2: null,
    },
  ];
  assert.equal(pcbSyncAllowed(netlistError), false);

  const importChanges = makeIR({});
  importChanges.nativeDrc.pcb = [
    {
      severity: "warn",
      rule: "Import Changes",
      errorType: "Clearance",
      explanation: "",
      position: { x: 0, y: 0 },
      designators: [],
      globalIndex: "",
      obj1: "",
      obj1Type: "",
      obj2: "",
      obj2Type: "",
      padRef: null,
      padRef2: null,
    },
  ];
  assert.equal(pcbSyncAllowed(importChanges), false);

  const otherWarning = makeIR({});
  otherWarning.nativeDrc.pcb = [
    {
      severity: "warn",
      rule: "Clearance",
      errorType: "Clearance",
      explanation: "",
      position: { x: 0, y: 0 },
      designators: [],
      globalIndex: "",
      obj1: "",
      obj1Type: "",
      obj2: "",
      obj2Type: "",
      padRef: null,
      padRef2: null,
    },
  ];
  assert.equal(pcbSyncAllowed(otherWarning), true);
});

test("会话所有权护栏：只允许关闭本进程 open 且非 origin:user 的会话", () => {
  const owned = new Set(["cli-session-1", "origin:user-abc"]);
  assert.equal(isOwnedSessionId("cli-session-1", owned), true);
  assert.equal(isOwnedSessionId("not-owned", owned), false);
  assert.equal(isProtectedSessionId("origin:user-abc"), true);
  assert.equal(isOwnedSessionId("origin:user-abc", owned), false); // 即使出现在登记表也拒绝
  assert.equal(isProtectedSessionId("cli-session-1"), false);
  assert.throws(() => assertOwnedSession("origin:user-abc", owned), /拒绝操作非本进程创建的会话/);
  assert.throws(() => assertOwnedSession("unknown", owned), /拒绝操作非本进程创建的会话/);
  assert.doesNotThrow(() => assertOwnedSession("cli-session-1", owned));
});

test("constraints：缺 IR 视为编程错误直接拒绝；powerNet 必须存在于 IR；非法属性键拒绝", () => {
  // 1) 不传 IR / IR 结构不完整 → 抛错（编程错误）
  assert.throws(
    () => validateEcoPlan(planWith(validPatches()), undefined as unknown as typeof IR),
    /必须基于真实 ProjectIR/,
  );
  assert.throws(
    () => validateEcoPlan(planWith(validPatches()), { components: [], nets: null } as unknown as typeof IR),
    /必须基于真实 ProjectIR/,
  );

  // 2) powerNet 不存在于 IR（CC 地网络 / I2C 电源网络各自检查）
  const noPower = makeIR({
    components: [
      makeComponent({ designator: "J1", kind: "connector" }),
      makeComponent({ designator: "R1", kind: "resistor" }),
    ],
    nets: [makeNet("I2C_SDA", [pin("J1", "SBU1", "SBU1"), pin("R1", "1", "1")])],
  });
  const ccMissingGnd = validateEcoPlan(
    planWith([{ ...validPatches()[2]!, params: { ...validPatches()[2]!.params, powerNet: "GND" } }]),
    noPower,
  );
  assert.ok(ccMissingGnd.errors.some((e) => /powerNet GND 不存在于 ProjectIR/.test(e)));
  const i2cMissingPower = validateEcoPlan(
    planWith([{ ...validPatches()[3]!, params: { ...validPatches()[3]!.params, powerNet: "VCC" } }]),
    noPower,
  );
  assert.ok(i2cMissingPower.errors.some((e) => /powerNet VCC 不存在于 ProjectIR/.test(e)));
  // IR 中有 VCC 时同一补丁通过 powerNet 校验（其它字段也保持合法）
  const withPower = makeIR({
    components: [
      makeComponent({ designator: "J1", kind: "connector" }),
      makeComponent({ designator: "R1", kind: "resistor" }),
    ],
    nets: [
      makeNet("I2C_SDA", [pin("J1", "SBU1", "SBU1"), pin("R1", "1", "1")]),
      makeNet("VCC", [pin("R1", "2", "2")]),
    ],
  });
  const i2cOk = validateEcoPlan(
    planWith([{ ...validPatches()[3]!, params: { ...validPatches()[3]!.params, powerNet: "VCC" } }]),
    withPower,
  );
  assert.equal(i2cOk.ok, true, i2cOk.errors.join("; "));

  // 3) set-value / set-lcsc 只允许白名单属性键
  const badKey = validateEcoPlan(
    planWith([
      {
        id: "p1",
        kind: "set-value",
        target: "R1",
        title: "",
        detail: "",
        fixExpectation: "",
        params: { designator: "R1", Value: "5.1k", Name: "5.1k", "Danger Key": "x" },
      },
    ]),
    withPower,
  );
  assert.ok(badKey.errors.some((e) => /不允许写入属性键 Danger Key/.test(e)));
  const badLcscKey = validateEcoPlan(
    planWith([
      {
        id: "p2",
        kind: "set-lcsc",
        target: "R1",
        title: "",
        detail: "",
        fixExpectation: "",
        params: { designator: "R1", "Supplier Part": "C25905", "LCSC Part Name": "x", "JLCPCB Part Class": "Basic Part", Magic: "1" },
      },
    ]),
    withPower,
  );
  assert.ok(badLcscKey.errors.some((e) => /不允许写入属性键 Magic/.test(e)));
});

test("createSnapshot：修改前整目录快照（含嵌套文件）且不修改原工程", () => {
  const root = mkdtempSync(join(tmpdir(), "jlc-eda-snap-"));
  try {
    const projectDir = join(root, "proj");
    mkdirSync(join(projectDir, "sch", "p1"), { recursive: true });
    writeFileSync(join(projectDir, "proj.eprj3"), '{"format":"folder"}', "utf8");
    writeFileSync(join(projectDir, "sch", "p1", "p1.esch2"), "schematic-bytes", "utf8");
    writeFileSync(join(projectDir, "pcb.epcb2"), "pcb-bytes", "utf8");

    const backupRoot = join(root, "backups");
    const snapshot = createSnapshot(join(projectDir, "proj.eprj3"), backupRoot);
    assert.equal(snapshot.files, 3);
    assert.ok(existsSync(join(snapshot.backupDir, "proj.eprj3")));
    assert.equal(readFileSync(join(snapshot.backupDir, "sch", "p1", "p1.esch2"), "utf8"), "schematic-bytes");
    assert.equal(readFileSync(join(snapshot.backupDir, "pcb.epcb2"), "utf8"), "pcb-bytes");
    // 原工程仍在原位且内容不变
    assert.equal(readFileSync(join(projectDir, "proj.eprj3"), "utf8"), '{"format":"folder"}');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("applyEcoPlan：beforeIr 与 plan.projectPath 不一致时在快照/写入前拒绝", async () => {
  const root = mkdtempSync(join(tmpdir(), "jlc-eda-ir-mismatch-"));
  try {
    const backupRoot = join(root, "backups");
    const workDir = join(root, "work");
    const plan = planWith(validPatches());
    // IR 来自 C:/memory/unit-test.eprj3，plan 指向 C:/x/project.eprj3
    assert.notEqual(IR.projectMeta.sourcePath, plan.projectPath);
    await assert.rejects(
      () => applyEcoPlan({} as never, plan, { backupRoot, workDir, beforeIr: IR }),
      /ECO 安全护栏拒绝执行：beforeIr 来自/,
    );
    assert.equal(existsSync(backupRoot), false);
    assert.equal(existsSync(workDir), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
