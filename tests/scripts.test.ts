/** Eco 修改脚本生成（纯字符串，不启动 EDA）：位号预检/保存后校验、属性白名单键、ZIP 截图、PCB 同步变量。 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildAddResistorPatchScript, buildPcbSyncScript, buildPropertyPatchScript, buildScreenshotScript } from "../src/eco/scripts.js";
import type { EcoPatch } from "../src/eco/types.js";

test("buildAddResistorPatchScript：放置前跨页位号预检 + 保存后读回查重 + 只在有 lcsc 时写入基础库属性", () => {
  const withLcsc: EcoPatch = {
    id: "cc",
    kind: "add-cc-pulldown",
    target: "J1.CC2",
    title: "",
    detail: "",
    fixExpectation: "",
    params: { connector: "J1", pinName: "CC2", net: "CC2", powerNet: "GND", value: "5.1k", designator: "R23", lcsc: "C23162", lcscName: "0402 5.1kΩ" },
  };
  const script = buildAddResistorPatchScript(withLcsc);
  assert.match(script, /sch_PrimitiveComponent\.getAll\(undefined, true\)/);
  assert.match(script, /const taken = new Set/);
  assert.match(script, /const planned = "R23"/);
  assert.match(script, /位号预检失败：位号已被占用/);
  assert.match(script, /保存后位号重名校验失败/);
  assert.match(script, /merged\["Supplier Part"\] = "C23162"/);
  assert.match(script, /merged\["JLCPCB Part Class"\] = "Basic Part"/);
  assert.match(script, /type: flagType, net: "GND"/);

  const noLcsc = buildAddResistorPatchScript({ ...withLcsc, params: { ...withLcsc.params, lcsc: "", lcscName: "" } });
  assert.doesNotMatch(noLcsc, /merged\["Supplier Part"\]/);
});

test("buildPropertyPatchScript：剔除保留键，只写业务属性键", () => {
  const script = buildPropertyPatchScript({
    id: "v",
    kind: "set-value",
    target: "R1",
    title: "",
    detail: "",
    fixExpectation: "",
    params: { designator: "R1", reason: "x", Value: "5.1k", Name: "5.1k", "Supplier Part": "C23162", "LCSC Part Name": "0402 5.1kΩ", "JLCPCB Part Class": "Basic Part" },
  });
  assert.match(script, /const writes = \{"Value":"5\.1k","Name":"5\.1k","Supplier Part":"C23162"/);
  assert.doesNotMatch(script, /"reason"/);
  assert.match(script, /if \(reserve\.indexOf\(key\) >= 0/);
  assert.match(script, /sch_Document\.save\(\)/);
});

test("buildScreenshotScript：返回导出路径，供 apply.ts 识别 ZIP 并解包多图页", () => {
  const script = buildScreenshotScript("before", "C:/tmp/shots/");
  assert.match(script, /getPngFile\(\{ fileName: "before" \}\)/);
  assert.match(script, /saveFileToFileSystem\("C:\/tmp\/shots\/", png, "before\.png"\)/);
});

test("buildPcbSyncScript：使用唯一变量名（避免与 PRELUDE 的 boards 冲突），回读校验新增位号", () => {
  const script = buildPcbSyncScript(["R23", "R24"]);
  assert.match(script, /const syncBoards = await eda\.dmt_Board\.getAllBoardsInfo\(\)/);
  // PRELUDE 里已声明 boards，同步脚本必须用独立变量名（只出现一次）
  assert.equal((script.match(/const boards = await eda\.dmt_Board/g) ?? []).length, 1);
  assert.match(script, /pcb_Document\.importChanges\(undefined, true\)/);
  assert.match(script, /const syncExpected = \["R23","R24"\]/);
  assert.match(script, /missingExpected/);
});
