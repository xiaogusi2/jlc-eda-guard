/**
 * 生成「故障样本」：复制 demo 工程到 _test/demo-faulty/，再用官方 sch/pcb API 注入故障。
 *
 * 注入的故障（全部通过 doc api 查证过的接口）：
 *  1. 原理图删除 C2（100nF）——net `$1N9962` 仅剩 U4.5 一个引脚，制造单端网络
 *  2. 原理图清空 R1 的 Value 属性——制造「阻容缺参数值」
 *  3. PCB 把 C5（VCC 去耦电容）沿远离所有 VCC 焊盘的方向拖远 50mm——制造去耦距离超标
 *
 * 用法：npm run fixtures:inject
 * 要求：只动 _test/demo-faulty/，绝不修改 _test/demo/ 原样本。
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { LcedaClient } from "../eda-bridge/client.js";

const ROOT = process.cwd();
const SRC_DIR = join(ROOT, "_test", "demo");
const SRC_MANIFEST = join(SRC_DIR, "示例工程_快速入门.eprj3");
const DST_DIR = join(ROOT, "_test", "demo-faulty");
const DST_MANIFEST = join(DST_DIR, "示例工程_故障样本.eprj3");

function prepareCopy(): void {
  if (!existsSync(SRC_MANIFEST)) throw new Error(`找不到原样本：${SRC_MANIFEST}`);
  // 安全护栏：只允许删除 _test/demo-faulty 目录
  const expected = join(ROOT, "_test", "demo-faulty");
  if (resolve(DST_DIR) !== expected) throw new Error(`拒绝删除非预期目录：${DST_DIR}`);
  rmSync(DST_DIR, { recursive: true, force: true });
  mkdirSync(DST_DIR, { recursive: true });
  cpSync(SRC_DIR, DST_DIR, { recursive: true });

  // 清单文件名与内部 name 保持同步，避免编辑器打开时重命名
  const raw = readFileSync(SRC_MANIFEST, "utf8");
  const manifest = JSON.parse(raw) as { name?: string };
  manifest.name = "示例工程_故障样本";
  writeFileSync(DST_MANIFEST, JSON.stringify(manifest, null, 2), "utf8");
  rmSync(join(DST_DIR, "示例工程_快速入门.eprj3"));
}

function buildInjectionScript(): string {
  return [
    "const out = { deleted: [], moved: null, warnings: [], savedSchematic: null, savedPcb: null };",
    "const sleep = (ms) => new Promise(r => setTimeout(r, ms));",
    "const deadline = Date.now() + 240000;",
    "let project = null;",
    "while (Date.now() < deadline) {",
    "  try { await eda.dmt_Project.waitForReady(); } catch (e) { /* not ready */ }",
    "  try { project = await eda.dmt_Project.getCurrentProjectInfo(); } catch (e) { project = null; }",
    "  if (project) break;",
    "  await sleep(250);",
    "}",
    "if (!project) throw new Error('PROJECT_NOT_READY');",
    "",
    "// ---- 故障 1：原理图删除 C2 ----",
    "const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();",
    "if (!pages || !pages.length) throw new Error('NO_SCHEMATIC_PAGE');",
    "const page = pages[0];",
    "const tab = await eda.dmt_EditorControl.openDocument(page.uuid);",
    "await eda.dmt_EditorControl.waitForDocumentReady(tab, 60000).catch(() => {});",
    "const schComps = (await eda.sch_PrimitiveComponent.getAll('part', false)) || [];",
    "out.schematicComponentCount = schComps.length;",
    "const c2 = schComps.find(c => c.getState_Designator() === 'C2');",
    "if (!c2) throw new Error('C2_NOT_FOUND');",
    "const c2Id = c2.getState_PrimitiveId();",
    "let delResult = null;",
    "try { delResult = await eda.sch_PrimitiveComponent.delete(c2Id); }",
    "catch (e) {",
    "  out.warnings.push('DELETE_SINGLE_FAILED: ' + String(e && e.message || e));",
    "  delResult = await eda.sch_PrimitiveComponent.delete([c2Id]);",
    "}",
    "out.deleted.push({ designator: 'C2', id: c2Id, result: delResult });",
    "",
    "// ---- 故障 2：清空 R1 的 Value 属性（缺阻值） ----",
    "const r1 = schComps.find(c => c.getState_Designator() === 'R1');",
    "if (!r1) throw new Error('R1_NOT_FOUND');",
    "const r1Id = r1.getState_PrimitiveId();",
    "const attrs = (await eda.sch_PrimitiveAttribute.getAll()) || [];",
    "const valueAttr = attrs.find(a => a.getState_ParentPrimitiveId() === r1Id && a.getState_Key() === 'Value');",
    "if (!valueAttr) { out.warnings.push('R1_VALUE_ATTR_NOT_FOUND'); }",
    "else {",
    "  const before = valueAttr.getState_Value();",
    "  valueAttr.setState_Value('');",
    "  if (typeof valueAttr.done === 'function') { try { valueAttr.done(); } catch (e) { out.warnings.push('ATTR_DONE_FAILED: ' + String(e && e.message || e)); } }",
    "  out.valueCleared = { designator: 'R1', attrId: valueAttr.getState_PrimitiveId(), before, after: valueAttr.getState_Value() };",
    "}",
    "try { out.savedSchematic = await eda.sch_Document.save(); }",
    "catch (e) { out.warnings.push('SCH_SAVE_FAILED: ' + String(e && e.message || e)); }",
    "",
    "// ---- 故障 3：PCB 把 C5 沿远离所有 VCC 焊盘的方向拖远 50mm ----",
    "const boards = await eda.dmt_Board.getAllBoardsInfo();",
    "if (!boards || !boards.length || !boards[0].pcb) throw new Error('NO_PCB_BOARD');",
    "const ptab = await eda.dmt_EditorControl.openDocument(boards[0].pcb.uuid);",
    "await eda.dmt_EditorControl.waitForDocumentReady(ptab, 60000).catch(() => {});",
    "const pcbComps = (await eda.pcb_PrimitiveComponent.getAll()) || [];",
    "out.pcbComponentCount = pcbComps.length;",
    "const c5 = pcbComps.find(c => c.getState_Designator() === 'C5');",
    "if (!c5) throw new Error('PCB_C5_NOT_FOUND');",
    "const from = { x: c5.getState_X(), y: c5.getState_Y() };",
    "let sx = 0, sy = 0, n = 0;",
    "for (const comp of pcbComps) {",
    "  if (comp.getState_Designator() === 'C5') continue;",
    "  let pads = [];",
    "  try { pads = (await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(comp.getState_PrimitiveId())) || []; } catch (e) { continue; }",
    "  for (const pad of pads) { if (pad.net === 'VCC') { sx += pad.x; sy += pad.y; n += 1; } }",
    "}",
    "if (!n) throw new Error('VCC_PADS_NOT_FOUND');",
    "const centroid = { x: sx / n, y: sy / n };",
    "let dx = from.x - centroid.x, dy = from.y - centroid.y;",
    "const len = Math.hypot(dx, dy);",
    "if (len < 1e-6) { dx = 1; dy = 0; } else { dx /= len; dy /= len; }",
    "const FAR_MIL = 2000; // 约 50.8mm",
    "c5.setState_X(from.x + dx * FAR_MIL);",
    "c5.setState_Y(from.y + dy * FAR_MIL);",
    "if (typeof c5.done === 'function') { try { c5.done(); } catch (e) { out.warnings.push('DONE_FAILED: ' + String(e && e.message || e)); } }",
    "const to = { x: c5.getState_X(), y: c5.getState_Y() };",
    "out.moved = { designator: 'C5', from, to, centroidMil: centroid, offsetMil: { dx: to.x - from.x, dy: to.y - from.y } };",
    "try { out.savedPcb = await eda.pcb_Document.save(); }",
    "catch (e) { out.warnings.push('PCB_SAVE_FAILED: ' + String(e && e.message || e)); }",
    "",
    "return out;",
  ].join("\n");
}

async function main(): Promise<void> {
  prepareCopy();
  console.log(`[inject] 已复制样本：${DST_DIR}`);

  const client = new LcedaClient({ workDir: join(ROOT, "data", "tmp") });
  const result = await client.withSession(DST_MANIFEST, async (session) => {
    return await client.invoke(session, buildInjectionScript(), { tag: "inject", timeoutMs: 300_000 });
  });

  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error("[inject] 失败：", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
