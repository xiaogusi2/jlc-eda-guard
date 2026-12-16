/**
 * 探针：统计原理图中各类图元的包围盒与范围（用于给 fixture 版式找空白区）。
 * 用法：npx tsx scripts/probe-graphics.ts [工程相对路径]
 */
import { resolve } from "node:path";
import { LcedaClient } from "../src/eda-bridge/client.js";

const PROJECT = process.argv[2] ?? "_test/protocol-fixture/示例工程_快速入门.eprj3";

const script = `
  async function main() {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let info = null;
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      try { await eda.dmt_Project.waitForReady(); } catch (e) {}
      try { info = await eda.dmt_Project.getCurrentProjectInfo(); } catch (e) { info = null; }
      if (info) break;
      await sleep(500);
    }
    if (!info) return { ok: false, error: "工程未加载" };
    const pageInfos = await eda.dmt_Schematic.getAllSchematicPagesInfo();
    const firstPage = (pageInfos || [])[0];
    const tabId = await eda.dmt_EditorControl.openDocument(firstPage.uuid);
    if (tabId) await eda.dmt_EditorControl.waitForDocumentReady(tabId, 120000).catch(() => {});
    await sleep(800);
    const names = ["Component", "Wire", "Text", "Attribute", "Rectangle", "Polygon", "Circle", "Arc", "Object", "Bus", "Pin"];
    const out = {};
    for (const name of names) {
      const api = eda["sch_Primitive" + name];
      if (!api || typeof api.getAllPrimitiveId !== "function") { out[name] = { missing: true }; continue; }
      try {
        const ids = await api.getAllPrimitiveId();
        const boxes = [];
        for (const id of ids || []) {
          const bb = await eda.sch_Primitive.getPrimitivesBBox([id]).catch(() => null);
          if (bb) boxes.push({ id, minX: bb.minX, minY: bb.minY, maxX: bb.maxX, maxY: bb.maxY });
        }
        out[name] = { count: (ids || []).length, boxes };
      } catch (e) {
        out[name] = { error: String(e) };
      }
    }
    return { ok: true, out };
  }
  return await main();`;

const client = new LcedaClient();
const result = await client.withSession(resolve(PROJECT), async (session) =>
  client.invoke(session, script, { tag: "graphics-probe", timeoutMs: 180000 }),
);
console.log(JSON.stringify(result, null, 1));
