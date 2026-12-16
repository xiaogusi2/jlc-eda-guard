/**
 * 一次性探针：逐页调用 sch_Drc.check(true,false,true)，确认多图页下 DRC 报错的
 * page 字段 / primitives.sheet 归属与重复情况。只读，不写文件。
 */
import { LcedaClient } from "../src/eda-bridge/client.js";
import { resolve } from "node:path";

const project = resolve(process.argv[2] ?? "_test/real-boards/GD32E230_copy+(1)_copy_copy/GD32E230_copy+(1)_copy_copy.eprj3");
const client = new LcedaClient({ workDir: resolve("data/tmp") });

const code = `
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const deadline = Date.now() + 60000;
let project = null;
while (Date.now() < deadline) {
  try { await eda.dmt_Project.waitForReady(); } catch (e) {}
  try { project = await eda.dmt_Project.getCurrentProjectInfo(); } catch (e) {}
  if (project) break;
  await sleep(250);
}
const pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo()) || [];
const out = [];
for (const p of pages) {
  const tab = await eda.dmt_EditorControl.openDocument(p.uuid);
  await eda.dmt_EditorControl.waitForDocumentReady(tab, 60000).catch(() => {});
  const drc = await eda.sch_Drc.check(true, false, true).catch(e => ({ error: String(e && e.message || e) }));
  out.push({
    pageName: p.name, pageUuid: p.uuid, isArray: Array.isArray(drc),
    count: Array.isArray(drc) ? drc.length : null,
    sample: Array.isArray(drc) ? drc.slice(0, 2) : drc,
  });
}
return out;
`;

await client.withSession(project, async (session) => {
  const out = await client.invoke<Record<string, unknown>>(session, code, { tag: "schdrcprobe" });
  console.log(JSON.stringify(out, null, 2));
}, { timeoutMs: 180000 });
