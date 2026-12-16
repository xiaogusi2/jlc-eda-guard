/**
 * 给协议规则测试工程补连线与网络符号（实测坐标，勿改）。
 *
 * 故障矩阵：
 *   CC1  → R21(5.1k) → GND      合格
 *   CC2  → 悬空                 故障：缺 5.1k 下拉
 *   I2C_SCL → R22 → VCC         合格
 *   I2C_SDA → 无上拉            故障：缺上拉
 *   UART_TX → U11.TXD / U12.TXD 故障：TX 连 TX 未交叉
 *
 * 用法：npx tsx scripts/wire-protocol-fixture.ts
 */
import { LcedaClient } from "../src/eda-bridge/client.js";

const PROJECT = "_test/protocol-fixture/协议规则测试工程.eprj3";

interface ProjectInfo {
  projectId: string;
  schematicName: string;
  pageName: string;
}

const script = `
  async function main() {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let info = null;
    for (let i = 0; i < 120; i++) {
      info = await eda.dmt_Project.getCurrentProjectInfo();
      if (info) break;
      await sleep(500);
    }
    if (!info) return { error: "project info null" };
    const board = info.data.find((d) => d.itemType === "Board");
    if (!board) return { error: "no board", itemTypes: info.data.map((d) => d.itemType) };
    const schematic = (board.schematic || (board.data || []).find((d) => d.itemType === "Schematic"));
    const page = schematic && schematic.page && schematic.page[0];
    const projectId = board.parentProjectUuid;
    const schematicName = schematic.name;
    const pageName = page.name;

    const base = { projectId, schematicName, pageName };
    const results = { projectId, schematicName, pageName, placed: null, wires: [], flags: [] };

    // R21：5.1k 基础库电阻，放在 CC1 通路下方
    const r21 = await eda.sch_PrimitiveComponent.placeComponentWithMouse({
      libraryUuid: "0819f05c4eef4c71ace90d822a990e87", uuid: "RMC04025.1K1%N", x: 60, y: 160,
      rotation: 0, mirror: false, addIntoBom: true, addIntoPcb: true
    });
    results.placed = r21;

    const routes = [
      { net: "I2C_SCL", line: [[245, 115], [245, 120], [180, 120]] },
      { net: "CC1",     line: [[20, 30], [20, 160], [40, 160]] },
      { net: "I2C_SDA", line: [[245, 125], [245, 160], [10, 160], [10, 60], [20, 60]] },
      { net: "UART_TX", line: [[215, 85], [215, 145], [310, 145], [310, 110], [300, 110]] },
      { net: "GND",     line: [[80, 160], [80, 180]] },
      { net: "VCC",     line: [[140, 120], [140, 100]] },
    ];
    for (const r of routes) {
      const wire = await eda.sch_SourcePrimitiveWire.add({ ...base, line: r.line, net: r.net });
      results.wires.push({ net: r.net, wire });
      await sleep(300);
    }

    const flags = [
      { type: "GROUND", net: "GND", x: 80, y: 180, rotation: 0 },
      { type: "POWER", net: "VCC", x: 140, y: 100, rotation: 0 },
    ];
    for (const f of flags) {
      const flag = await eda.sch_SourcePrimitiveComponent.addNetFlag({ ...base, ...f });
      results.flags.push({ net: f.net, flag });
      await sleep(300);
    }

    await eda.sch_Document.save();
    await eda.sch_Document.waitForAllDocsConsistent();
    await sleep(1500);

    const r21id = r21 && r21.value && r21.value.primitiveId;
    if (r21id) {
      results.r21Geometry = await eda.sch_SourcePin.getGeometry({ ...base, primitiveId: r21id });
    }
    const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(r21id);
    results.r21Pins = (pins || []).map((p) => ({ number: p.pinNumber, name: p.pinName }));

    return results;
  }
  return await main();
`;

const client = new LcedaClient();
const out = await client.withSession(PROJECT, (session) => client.invoke(session, script, { tag: "wireproto", timeoutMs: 180_000 }));
console.log(JSON.stringify(out, null, 2));
