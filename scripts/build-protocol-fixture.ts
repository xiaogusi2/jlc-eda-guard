/**
 * 重建协议规则测试工程（v3，全部走 Source 层 API）。
 *
 * 故障矩阵：
 *   CC1  → R21(5.1k) → GND      合格
 *   CC2  → 悬空                 故障：缺 5.1k 下拉
 *   I2C_SCL → R22 → VCC         合格
 *   I2C_SDA → 无上拉            故障：缺上拉
 *   UART_TX → U11.TXD / U12.TXD 故障：TX 连 TX 未交叉
 *
 * 说明：不修改清单文件名，避免编辑器重写清单后工程无法再打开。
 * 用法：npx tsx scripts/build-protocol-fixture.ts
 */
import { cpSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { LcedaClient } from "../src/eda-bridge/client.js";

const DEMO = "_test/demo";
const DEST = "_test/protocol-fixture";
const MANIFEST = "示例工程_快速入门.eprj3";
const PROJECT = resolve(join(DEST, MANIFEST)).replace(/\\/g, "/");

const script = `
  async function main() {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const SYS = "0819f05c4eef4c71ace90d822a990e87";
    let info = null;
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      try { await eda.dmt_Project.waitForReady(); } catch (e) { /* 尚未就绪 */ }
      try { info = await eda.dmt_Project.getCurrentProjectInfo(); } catch (e) { info = null; }
      if (info) break;
      await sleep(250);
    }
    if (!info) return { error: "project not ready" };

    // 打开 P1 图页，保证画布一致性与 save 可用
    const pageInfos = await eda.dmt_Schematic.getAllSchematicPagesInfo();
    if (!pageInfos || pageInfos.length === 0) return { error: "no schematic pages" };
    const firstPage = pageInfos[0];
    const tabId = await eda.dmt_EditorControl.openDocument(firstPage.uuid);
    if (tabId) await eda.dmt_EditorControl.waitForDocumentReady(tabId, 60_000).catch(() => {});
    await sleep(800);
    const board = info.data.find((d) => d.itemType === "Board");
    const schematic = board.schematic || (board.data || []).find((d) => d.itemType === "Schematic");
    const page = (schematic.page && schematic.page.find((p) => p.uuid === firstPage.uuid)) || schematic.page[0];
    const projectId = board.parentProjectUuid;
    const base = { projectId, schematicName: schematic.name, pageName: page.name };
    const log = { projectId, schematicName: schematic.name, pageName: page.name };

    // 1) 清空
    const comps = await eda.sch_PrimitiveComponent.getAll(undefined, true);
    const wires = await eda.sch_PrimitiveWire.getAll();
    log.deleted = (comps || []).length;
    log.deletedWires = (wires || []).length;
    for (const c of comps || []) await eda.sch_PrimitiveComponent.delete(c.primitiveId);
    for (const w of wires || []) await eda.sch_PrimitiveWire.delete(w.primitiveId);

    // 2) 放置（Source 层，立即落盘）
    const place = async (designator, name, x, y) => {
      const res = await eda.sch_SourcePrimitiveComponent.add({ ...base, libraryUuid: SYS, name, x, y, designator });
      if (!res || !res.ok) throw new Error("add " + name + " failed: " + JSON.stringify(res && res.error));
      return res.value.primitiveId;
    };
    // 版式：全部放进右侧「方波产生电路」空白图框（x 940~1630, y 600~910），
    // 避开左侧教程文字 + 二维码（x 20~930），让 before.png / after.png 干净可读。
    const ids = {
      J1:  await place("J1",  "USB3.1TYPE-C16P", 1030, 780),
      U10: await place("U10", "STM32F103C8T6", 1320, 760),
      U11: await place("U11", "CH340C", 1540, 830),
      U12: await place("U12", "CH340N", 1520, 710),
      R22: await place("R22", "0402", 1030, 880),
      R21: await place("R21", "RMC04025.1K1%N", 1030, 680),
    };
    log.ids = ids;

    // 3) 引脚几何
    const geom = async (primitiveId) => {
      const res = await eda.sch_SourcePin.getGeometry({ ...base, primitiveId });
      if (!res || !res.ok) throw new Error("geometry failed " + primitiveId + ": " + JSON.stringify(res && res.error));
      return res.value;
    };
    const pin = async (primitiveId, pinName) => {
      const pins = await geom(primitiveId);
      const hit = pins.find((p) => String(p.pinName).toUpperCase() === pinName.toUpperCase());
      if (!hit) throw new Error("pin " + pinName + " not found; have " + pins.map((p) => p.pinName).join(","));
      return { x: hit.x, y: hit.y, pinNumber: hit.pinNumber };
    };
    const cc1  = await pin(ids.J1, "CC1");
    const sbu1 = await pin(ids.J1, "SBU1");
    const pb6  = await pin(ids.U10, "PB6");
    const pb7  = await pin(ids.U10, "PB7");
    const txd11 = await pin(ids.U11, "TXD");
    const txd12 = await pin(ids.U12, "TXD");
    const r21pins = await geom(ids.R21);
    const r22pins = await geom(ids.R22);
    log.pins = { cc1, sbu1, pb6, pb7, txd11, txd12, r21: r21pins, r22: r22pins };
    if (r21pins.length < 2) throw new Error("R21 has < 2 pins: " + JSON.stringify(r21pins));
    if (r22pins.length < 2) throw new Error("R22 has < 2 pins: " + JSON.stringify(r22pins));
    const r21a = r21pins[0], r21b = r21pins[1];
    const r22a = r22pins[0], r22b = r22pins[1];

    // 4) 连线：端点与引脚连接点完全一致
    log.wires = [];
    const wire = async (net, line) => {
      const res = await eda.sch_SourcePrimitiveWire.add({ ...base, net, line });
      log.wires.push({ net, ok: res && res.ok, value: res && res.value, error: res && res.error });
      if (!res || !res.ok) throw new Error("wire " + net + " failed: " + JSON.stringify(res && res.error));
      await sleep(200);
    };
    await wire("CC1",     [[cc1.x, cc1.y], [cc1.x, r21a.y], [r21a.x, r21a.y]]);
    await wire("GND",     [[r21b.x, r21b.y], [r21b.x, r21b.y + 20]]);
    await wire("I2C_SCL", [[pb6.x, pb6.y], [pb6.x, r22b.y], [r22b.x, r22b.y]]);
    await wire("VCC",     [[r22a.x, r22a.y], [r22a.x, r22a.y - 20]]);
    await wire("I2C_SDA", [[pb7.x, pb7.y], [pb7.x + 20, pb7.y], [pb7.x + 20, 615], [975, 615], [975, sbu1.y], [sbu1.x, sbu1.y]]);
    await wire("UART_TX", [[txd11.x, txd11.y], [txd11.x, 900], [1610, 900], [1610, txd12.y], [txd12.x, txd12.y]]);

    // 5) 网络符号
    log.flags = [];
    const flag = async (type, net, x, y) => {
      const res = await eda.sch_SourcePrimitiveComponent.addNetFlag({ ...base, type, net, x, y, rotation: 0 });
      log.flags.push({ net, ok: res && res.ok, value: res && res.value, error: res && res.error });
      if (!res || !res.ok) throw new Error("flag " + net + " failed: " + JSON.stringify(res && res.error));
      await sleep(200);
    };
    await flag("Ground", "GND", r21b.x, r21b.y + 20);
    await flag("Power",  "VCC", r22a.x, r22a.y - 20);

    await eda.sch_Document.save();
    await eda.sch_SourceDocument.waitForPersistReady();
    await eda.sch_Document.waitForAllDocsConsistent();
    await sleep(500);
    return log;
  }
  return await main();
`;

rmSync(DEST, { recursive: true, force: true });
cpSync(DEMO, DEST, { recursive: true });

const client = new LcedaClient();
const out = await client.withSession(PROJECT, (session) => client.invoke(session, script, { tag: "buildproto", timeoutMs: 300_000 }));
console.log(JSON.stringify(out, null, 2));
