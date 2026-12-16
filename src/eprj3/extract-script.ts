/**
 * 提取脚本生成器。
 *
 * 这里生成的是「在 lceda-pro 编辑器里执行的 JS 源码」，不是本仓库的 TS 代码。
 * 因此：
 * - 只用官方 eda.* API，不引用任何外部模块
 * - 生成脚本自己轮询 waitForReady（open 返回时工程还在加载）
 * - 返回值必须是 JSON 可序列化对象
 *
 * 已验证的官方接口（v4.1.128，doc api 实测）：
 * - dmt_Project.getCurrentProjectInfo / waitForReady
 * - dmt_Schematic.getAllSchematicPagesInfo
 * - dmt_EditorControl.openDocument + waitForDocumentReady
 * - sch_PrimitiveComponent.getAll("part", false) -> getState_Designator()
 * - sch_ManufactureData.getNetlistFile(name, "JLCEDA") / getBomFile(name, "csv")
 * - sys_FileSystem.saveFileToFileSystem(uri, file, name)
 * - dmt_Board.getAllBoardsInfo -> board.pcb.uuid
 * - pcb_PrimitiveComponent.getAll / getAllPinsByPrimitiveId
 * - sch_Drc.check(true, false, true)
 * - pcb_Drc.checkDetailed({ includeGroups: true })
 */

export interface ExtractionPaths {
  /** 网表 JSON 落盘路径（正斜杠） */
  netlistPath: string;
  /** BOM CSV 落盘路径（正斜杠） */
  bomPath: string;
  /** 等待工程就绪的总预算（毫秒） */
  readyTimeoutMs: number;
}

export function buildExtractionScript(paths: ExtractionPaths): string {
  const netlist = JSON.stringify(paths.netlistPath);
  const bom = JSON.stringify(paths.bomPath);
  const ready = String(paths.readyTimeoutMs);

  return [
    "const out = { project: null, pages: [], files: {}, pcb: null, warnings: [] };",
    "const NETLIST_PATH = " + netlist + ";",
    "const BOM_PATH = " + bom + ";",
    "const READY_TIMEOUT = " + ready + ";",
    "const sleep = (ms) => new Promise(r => setTimeout(r, ms));",
    "const deadline = Date.now() + READY_TIMEOUT;",
    "let project = null;",
    "while (Date.now() < deadline) {",
    "  try { await eda.dmt_Project.waitForReady(); } catch (e) { /* 尚未就绪 */ }",
    "  try { project = await eda.dmt_Project.getCurrentProjectInfo(); } catch (e) { project = null; }",
    "  if (project) break;",
    "  await sleep(250);",
    "}",
    "if (!project) throw new Error('PROJECT_NOT_READY: 工程在超时内未就绪');",
    "out.project = { friendlyName: project.friendlyName, name: project.name, uuid: project.uuid, description: project.description || '' };",
    "",
    "// 1. 原理图：逐页激活取位号清单；官方 sch_Drc.check 返回全工程结果，只调用一次（按 primitives.sheet 归属图页）",
    "const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();",
    "let drcCaptured = false;",
    "for (const p of pages) {",
    "  const rec = { name: p.name, uuid: p.uuid, designators: [], drc: [], drcError: null };",
    "  try {",
    "    const tab = await eda.dmt_EditorControl.openDocument(p.uuid);",
    "    if (!tab) { rec.drcError = 'OPEN_DOCUMENT_FAILED'; } else {",
    "      await eda.dmt_EditorControl.waitForDocumentReady(tab, 60000).catch(() => {});",
    "      const comps = (await eda.sch_PrimitiveComponent.getAll('part', false)) || [];",
    "      rec.designators = comps.map(c => c.getState_Designator());",
    "      if (!drcCaptured) {",
    "        const drc = await eda.sch_Drc.check(true, false, true).catch(e => ({ error: String(e && e.message || e) }));",
    "        if (Array.isArray(drc)) { rec.drc = drc; drcCaptured = true; } else rec.drcError = String(drc && drc.error || drc);",
    "      }",
    "    }",
    "  } catch (e) { rec.drcError = String(e && e.message || e); }",
    "  out.pages.push(rec);",
    "}",
    "",
    "// 2. 网表 + BOM（需要一张激活的原理图页）",
    "try {",
    "  const nl = await eda.sch_ManufactureData.getNetlistFile('netlist-jlc.json', 'JLCEDA');",
    "  out.files.netlist = await eda.sys_FileSystem.saveFileToFileSystem(NETLIST_PATH, nl, 'netlist-jlc.json');",
    "} catch (e) { out.warnings.push('NETLIST_EXPORT_FAILED: ' + String(e && e.message || e)); }",
    "try {",
    "  const bomFile = await eda.sch_ManufactureData.getBomFile('bom.csv', 'csv');",
    "  out.files.bom = await eda.sys_FileSystem.saveFileToFileSystem(BOM_PATH, bomFile, 'bom.csv');",
    "} catch (e) { out.warnings.push('BOM_EXPORT_FAILED: ' + String(e && e.message || e)); }",
    "",
    "// 3. PCB：板子 -> pcb 文档 -> 器件与焊盘 -> checkDetailed",
    "try {",
    "  const boards = await eda.dmt_Board.getAllBoardsInfo();",
    "  if (boards && boards.length > 0 && boards[0].pcb) {",
    "    const board = boards[0];",
    "    const tab = await eda.dmt_EditorControl.openDocument(board.pcb.uuid);",
    "    if (!tab) { out.warnings.push('PCB_OPEN_FAILED'); } else {",
    "      await eda.dmt_EditorControl.waitForDocumentReady(tab, 60000).catch(() => {});",
    "      const comps = (await eda.pcb_PrimitiveComponent.getAll()) || [];",
    "      const list = [];",
    "      for (const c of comps) {",
    "        const id = c.getState_PrimitiveId();",
    "        let pads = [];",
    "        try {",
    "          const raw = (await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(id)) || [];",
    "          pads = raw.map(p => ({ primitiveId: String(p.primitiveId === undefined ? '' : p.primitiveId), padNumber: String(p.padNumber === undefined ? '' : p.padNumber), x: p.x, y: p.y, net: p.net || '' }));",
    "        } catch (e) { out.warnings.push('PCB_PADS_FAILED ' + c.getState_Designator() + ': ' + String(e && e.message || e)); }",
    "        list.push({ designator: c.getState_Designator(), name: c.getState_Name() || '', layer: c.getState_Layer(), x: c.getState_X(), y: c.getState_Y(), rotation: c.getState_Rotation(), pads });",
    "      }",
    "      const drc = await eda.pcb_Drc.checkDetailed({ includeGroups: true }).catch(e => ({ error: String(e && e.message || e) }));",
    "      out.pcb = { name: board.pcb.name, uuid: board.pcb.uuid, components: list, drc };",
    "    }",
    "  } else { out.warnings.push('NO_PCB_BOARD'); }",
    "} catch (e) { out.warnings.push('PCB_READ_FAILED: ' + String(e && e.message || e)); }",
    "",
    "return out;",
  ].join("\n");
}
