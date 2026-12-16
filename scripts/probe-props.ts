/** 探针 3：用 board.schematic 推导 schematicName，打印器件属性表键。 */
import { resolve } from "node:path";
import { LcedaClient } from "../src/eda-bridge/client.js";

const project = resolve(process.argv[2] ?? "_test/protocol-fixture/示例工程_快速入门.eprj3");
const targets = (process.argv[3] ?? "R22,U12,J1").split(",");

const script = `async function main() {
  const targets = ${JSON.stringify(targets)};
  const result = [];
  let info = null;
  for (let i = 0; i < 120; i++) {
    try { await eda.dmt_Project.waitForReady(); info = await eda.dmt_Project.getCurrentProjectInfo(); } catch (e) { info = null; }
    if (info) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const step = async (name, fn) => { try { return await fn(); } catch (e) { result.push({ step: name, error: String(e && e.message || e) }); return null; } };
  const pageInfos = await step("pages", () => eda.dmt_Schematic.getAllSchematicPagesInfo());
  const firstPage = (pageInfos || [])[0];
  const boardItem = (info && info.data || []).find((d) => d.itemType === "Board");
  const schematic = boardItem ? (boardItem.schematic || (boardItem.data || []).find((d) => d.itemType === "Schematic")) : null;
  const board = (await step("boards", () => eda.dmt_Board.getAllBoardsInfo()) || [])[0];
  const projectId = board ? board.parentProjectUuid : null;
  const page = schematic ? ((schematic.page || []).find((p) => p.uuid === firstPage.uuid) || (schematic.page || [])[0]) : null;
  result.push({ step: "names", schematicName: schematic ? schematic.name : null, pageName: page ? page.name : null });
  const tab = await step("openDocument", () => eda.dmt_EditorControl.openDocument(firstPage.uuid));
  if (tab) await step("waitReady", () => eda.dmt_EditorControl.waitForDocumentReady(tab, 30000));
  const comps = await step("getAll", () => eda.sch_PrimitiveComponent.getAll(undefined, false));
  for (const c of comps || []) {
    const designator = c.getState_Designator();
    if (!targets.includes(designator)) continue;
    const base = { projectId, schematicName: schematic ? schematic.name : "", pageName: page ? page.name : "" };
    const detail = await step("get:" + designator, () => eda.sch_SourcePrimitiveComponent.get(Object.assign({}, base, { primitiveId: c.getState_PrimitiveId() })));
    result.push({ designator, ok: detail ? detail.ok : null, props: detail && detail.ok ? detail.value.properties : detail });
  }
  return result;
}
return await main();`;

const client = new LcedaClient({ workDir: resolve("data/tmp") });
const session = await client.open(project, { headless: true });
try {
  const out = await client.invoke(session, script, { tag: "probe-props3", timeoutMs: 150_000 });
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
} finally {
  await client.close(session);
}
