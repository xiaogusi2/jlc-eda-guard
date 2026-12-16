/**
 * 一次性探针：抓取 pcb_Drc.checkDetailed 的完整违规对象 + 焊盘坐标，
 * 用于把 "Common: Common" 细化成 位号/焊盘/网络/坐标。
 * 只读 demo 工程，不写文件。
 */
import { LcedaClient, toCliPath } from "../src/eda-bridge/client.js";
import { resolve } from "node:path";

const project = resolve(process.argv[2] ?? "_test/demo/示例工程_快速入门.eprj3");
const client = new LcedaClient({ workDir: resolve("data/tmp") });

const code = `
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 240; i++) {
  const st = await eda.dmt_Project.getReadyState();
  if (st && st.ready) break;
  await sleep(250);
}
const info = await eda.dmt_Project.getCurrentProjectInfo();
const board = (info.data || []).find((d) => d.itemType === "Board");
if (!board || !board.pcb) return { error: "no board" };
const tabId = await eda.dmt_EditorControl.openDocument(board.pcb.uuid);
await eda.dmt_EditorControl.waitForDocumentReady(tabId, 120000);
const drc = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
const violations = (drc.violations || []).map((v) => ({
  rule: v.ruleName, errorType: v.errorType, layerIds: v.layerIds,
  positionMil: v.position, obj1: v.obj1, obj1Type: v.obj1Type,
  obj2: v.obj2, obj2Type: v.obj2Type, explanation: v.explanation,
  minDistance10mil: v.minDistance, clearance10mil: v.clearance, globalIndex: v.globalIndex,
}));
const pads = [];
const comps = await eda.pcb_PrimitiveComponent.getAll();
for (const c of comps || []) {
  const pid = c.getState_PrimitiveId();
  const desig = c.getState_Designator();
  const list = await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(pid);
  for (const p of list || []) {
    pads.push({ designator: desig, pad: p.padNumber, net: p.net, x: p.x, y: p.y });
  }
}
return { state: drc.state, totalCount: drc.totalCount, failedItems: drc.failedItems,
  groups: drc.groups, violations, compCount: (comps || []).length, pads };
`;

await client.withSession(project, async (session) => {
  const out = await client.invoke<Record<string, unknown>>(session, code, { tag: "drcprobe" });
  console.log(JSON.stringify(out, null, 2));
}, { timeoutMs: 180000 });
