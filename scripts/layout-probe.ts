/**
 * 探针：验证原理图图元 BBox / getElementsInRegion 的真实返回结构，用于排版避让。
 * 用法：npx tsx scripts/layout-probe.ts [工程相对路径]
 */
import { LcedaClient } from "../src/eda-bridge/client.js";
import { resolve } from "node:path";

const PROJECT = process.argv[2] ?? "_test/eco-demo/示例工程_快速入门.eprj3";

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
    const boards = await eda.dmt_Board.getAllBoardsInfo();
    const board = (boards || [])[0];
    const boardItem = (info.data || []).find((d) => d.itemType === "Board");
    const schematic = boardItem ? (boardItem.schematic || (boardItem.data || []).find((d) => d.itemType === "Schematic")) : null;
    const page = (schematic.page || []).find((p) => p.uuid === firstPage.uuid) || (schematic.page || [])[0];
    const base = { projectId: board.parentProjectUuid, schematicName: schematic.name, pageName: page.name };

    const classes = {
      Component: eda.sch_PrimitiveComponent,
      Wire: eda.sch_PrimitiveWire,
      Text: eda.sch_PrimitiveText,
      Attribute: eda.sch_PrimitiveAttribute,
    };
    const counts = {};
    const allIds = [];
    for (const key of Object.keys(classes)) {
      const t0 = Date.now();
      const ids = await classes[key].getAllPrimitiveId();
      counts[key] = { count: (ids || []).length, ms: Date.now() - t0 };
      for (const id of ids || []) allIds.push(id);
    }
    const stage = ${JSON.stringify(process.argv[3] ?? "counts")};
    if (stage === "counts") return { ok: true, base, counts, allIdCount: allIds.length };
    const t1 = Date.now();
    const bboxAll = await eda.sch_Primitive.getPrimitivesBBox(allIds).catch((e) => ({ err: String(e) }));
    const bboxMs = Date.now() - t1;
    if (stage === "bboxall") return { ok: true, base, counts, allIdCount: allIds.length, bboxAll, bboxMs };
    const textIds = await eda.sch_PrimitiveText.getAllPrimitiveId();
    const textBoxes = [];
    for (let i = 0; i < Math.min(textIds.length, 3); i++) {
      textBoxes.push(await eda.sch_Primitive.getPrimitivesBBox([textIds[i]]).catch((e) => ({ err: String(e) })));
    }
    if (stage === "textbbox") return { ok: true, base, counts, bboxAll, bboxMs, textBoxes };
    if (stage === "allboxes") {
      const t2 = Date.now();
      const boxes = [];
      for (const key of Object.keys(classes)) {
        const ids = await classes[key].getAllPrimitiveId();
        for (const id of ids || []) {
          const bb = await eda.sch_Primitive.getPrimitivesBBox([id]).catch(() => null);
          if (bb) boxes.push({ id, cat: key, minX: bb.minX, minY: bb.minY, maxX: bb.maxX, maxY: bb.maxY });
        }
      }
      return { ok: true, base, counts, allIdCount: allIds.length, bboxMs: Date.now() - t2, boxCount: boxes.length, boxes };
    }
    let regionRes = null;
    try {
      regionRes = await eda.sch_Document.getElementsInRegion({ ...base, region: { minX: -100000, minY: -100000, maxX: 100000, maxY: 100000 } });
    } catch (e) { regionRes = { err: String(e) }; }
    return {
      ok: true, base, counts, allIdCount: allIds.length, bboxAll, bboxMs, textBoxes,
      regionOk: regionRes && regionRes.ok,
      regionErr: regionRes && regionRes.error,
      regionKeys: regionRes && regionRes.value ? Object.keys(regionRes.value).slice(0, 20) : null,
      regionSample: JSON.stringify(regionRes && regionRes.value).slice(0, 3000),
    };
  }
  return await main();`;

const client = new LcedaClient();
const result = await client.withSession(resolve(PROJECT), async (session) => client.invoke(session, script, { tag: "layout-probe", timeoutMs: 90000 }));
console.log(JSON.stringify(result, null, 2));
