/**
 * 生成在编辑器内执行的修复脚本。
 *
 * 所有脚本都遵循同一套已验证的 Source API 约定：
 *  - projectId 取自 board.parentProjectUuid
 *  - schematicName 取自 board.schematic.name（不是图页名）
 *  - properties 是整表覆盖，保留键必须原样剔除后再提交
 *  - 修改后 sch_Document.save() + sch_SourceDocument.waitForPersistReady()
 */
import type { EcoPatch } from "./types.js";
import { FIND_SAFE_PLACEMENT_SOURCE } from "./layout.js";

/** 把排版避让算法一并嵌入编辑器脚本（纯函数源码）。 */
function layoutSource(): string {
  return `\n${FIND_SAFE_PLACEMENT_SOURCE}\n`;
}

const RESERVED_KEYS = [
  "Symbol",
  "SymbolName",
  "Device",
  "DeviceName",
  "Devices",
  "Footprint",
  "FootprintName",
  "Footprints",
  "Unique ID",
  "3D Model",
  "3D Model Title",
  "3D Model Transform",
];

/** 公共前导：等待工程就绪 + 打开所有图页 + 解析 projectId/schematicName。 */
const PRELUDE = `
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let info = null;
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    try { await eda.dmt_Project.waitForReady(); } catch (e) { /* 未就绪 */ }
    try { info = await eda.dmt_Project.getCurrentProjectInfo(); } catch (e) { info = null; }
    if (info) break;
    await sleep(500);
  }
  if (!info) return { ok: false, error: "工程尚未加载完成" };
  const pageInfos = await eda.dmt_Schematic.getAllSchematicPagesInfo();
  const firstPage = (pageInfos || [])[0];
  if (!firstPage) return { ok: false, error: "工程里没有原理图页" };
  const tabId = await eda.dmt_EditorControl.openDocument(firstPage.uuid);
  if (tabId) await eda.dmt_EditorControl.waitForDocumentReady(tabId, 120000).catch(() => {});
  await sleep(600);
  const boards = await eda.dmt_Board.getAllBoardsInfo();
  const board = (boards || [])[0];
  const boardItem = (info.data || []).find((d) => d.itemType === "Board");
  const schematic = boardItem ? (boardItem.schematic || (boardItem.data || []).find((d) => d.itemType === "Schematic")) : null;
  if (!board || !schematic) return { ok: false, error: "无法解析 board/schematic" };
  const projectId = board.parentProjectUuid;
  const page = (schematic.page || []).find((p) => p.uuid === firstPage.uuid) || (schematic.page || [])[0];
  const base = { projectId, schematicName: schematic.name, pageName: page.name };`;

const SAVE = `
  await eda.sch_Document.save();
  await eda.sch_SourceDocument.waitForPersistReady().catch(() => {});
  await eda.sch_Document.waitForAllDocsConsistent().catch(() => {});`;

/** 按位号写入属性（值 / 立创编号），整表覆盖但剔除保留键。 */
export function buildPropertyPatchScript(patch: EcoPatch): string {
  const designator = String(patch.params.designator ?? patch.target);
  const props: Record<string, string> = {};
  for (const [key, value] of Object.entries(patch.params)) {
    if (key === "designator" || key === "reason") continue;
    props[key] = String(value);
  }
  const propsJson = JSON.stringify(props);

  return `async function main() {${PRELUDE}
  const reserve = ${JSON.stringify(RESERVED_KEYS)};
  const writes = ${propsJson};
  const comps = await eda.sch_PrimitiveComponent.getAll(undefined, false);
  const target = (comps || []).find((c) => c.getState_Designator() === ${JSON.stringify(designator)});
  if (!target) return { ok: false, error: "未找到位号 " + ${JSON.stringify(designator)} };
  const primitiveId = target.getState_PrimitiveId();
  const detail = await eda.sch_SourcePrimitiveComponent.get({ ...base, primitiveId });
  if (!detail || !detail.ok) return { ok: false, error: "读取属性失败: " + JSON.stringify(detail && detail.error) };
  const merged = {};
  for (const key of Object.keys(detail.value.properties || {})) {
    if (reserve.indexOf(key) >= 0 || key === "Designator") continue;
    merged[key] = detail.value.properties[key];
  }
  for (const key of Object.keys(writes)) merged[key] = writes[key];
  const updated = await eda.sch_SourcePrimitiveComponent.update({ ...base, primitiveId, properties: merged });
  if (!updated || !updated.ok) return { ok: false, error: "写属性失败: " + JSON.stringify(updated && updated.error) };${SAVE}
  return { ok: true, designator: ${JSON.stringify(designator)}, writes, propsKeys: Object.keys(merged) };
}
return await main();`;
}

/** 补一颗下拉/上拉电阻 + 连线 + 网络符号（Type-C CC 下拉 / I2C 上拉通用）。 */
export function buildAddResistorPatchScript(patch: EcoPatch): string {
  const connector = String(patch.params.connector ?? "");
  const pinName = String(patch.params.pinName ?? "");
  const netHint = String(patch.params.net ?? "");
  const powerNet = String(patch.params.powerNet ?? "");
  const value = String(patch.params.value ?? "5.1k");
  const flagType = String(patch.params.flagType ?? "Ground");
  const devName = String(patch.params.deviceName ?? "0402");
  const lcsc = String(patch.params.lcsc ?? "");
  const lcscName = String(patch.params.lcscName ?? "");
  const plannedDesignator = String(patch.params.designator ?? "");

  return `async function main() {${PRELUDE}
  const SYS = "0819f05c4eef4c71ace90d822a990e87";${layoutSource()}
  const pinName = ${JSON.stringify(pinName)};
  const flagType = ${JSON.stringify(flagType)};
  const netHint = ${JSON.stringify(netHint)};
  const comps0 = await eda.sch_PrimitiveComponent.getAll(undefined, false);
  const source = (comps0 || []).find((c) => c.getState_Designator() === ${JSON.stringify(connector)});
  if (!source) return { ok: false, error: "未找到连接器 " + ${JSON.stringify(connector)} };
  const sourceId = source.getState_PrimitiveId();
  const geom = await eda.sch_SourcePin.getGeometry({ ...base, primitiveId: sourceId });
  if (!geom || !geom.ok) return { ok: false, error: "读取引脚几何失败: " + JSON.stringify(geom && geom.error) };
  const pin = (geom.value || []).find((p) => String(p.pinName).toUpperCase() === pinName.toUpperCase());
  if (!pin) return { ok: false, error: "引脚不存在: " + pinName + "；已有 " + (geom.value || []).map((p) => p.pinName).join(",") };

  // 放置前预检位号占用（跨页）：规划阶段给出的位号若已被占用，或未给出，则取全工程最大 R 序号 + 1 的下一个空闲位号
  const allComps = (await eda.sch_PrimitiveComponent.getAll(undefined, true)) || [];
  const taken = new Set(allComps.map((c) => c.getState_Designator() || "").filter(Boolean));
  let maxR = 0;
  for (const d of taken) {
    const m = /^R(\\d+)$/.exec(d);
    if (m) maxR = Math.max(maxR, parseInt(m[1], 10));
  }
  const planned = ${JSON.stringify(plannedDesignator)};
  let designator = planned && !taken.has(planned) ? planned : "";
  if (!designator) {
    let n = maxR + 1;
    while (taken.has("R" + n)) n++;
    designator = "R" + n;
  }
  if (taken.has(designator)) return { ok: false, error: "位号预检失败：位号已被占用 " + designator };

  // 排版避让：读取图页上全部图元（器件/导线/文本/属性/二进制对象如图像/图形）的包围盒
  let srcBox = null;
  try { const b0 = await eda.sch_Primitive.getPrimitivesBBox([sourceId]); if (b0) srcBox = { minX: b0.minX, minY: b0.minY, maxX: b0.maxX, maxY: b0.maxY }; } catch (e) { srcBox = null; }
  const obstacleClasses = [
    eda.sch_PrimitiveComponent, eda.sch_PrimitiveWire, eda.sch_PrimitiveText, eda.sch_PrimitiveAttribute,
    eda.sch_PrimitiveObject, eda.sch_PrimitiveRectangle, eda.sch_PrimitiveCircle, eda.sch_PrimitiveArc,
    eda.sch_PrimitivePolygon, eda.sch_PrimitiveBus,
  ].filter(Boolean);
  const obstacles = [];
  let bminX = Infinity, bminY = Infinity, bmaxX = -Infinity, bmaxY = -Infinity;
  for (const cls of obstacleClasses) {
    let ids = [];
    try { ids = (await cls.getAllPrimitiveId()) || []; } catch (e) { ids = []; }
    for (const id of ids) {
      const bb = await eda.sch_Primitive.getPrimitivesBBox([id]).catch(() => null);
      if (!bb) continue;
      obstacles.push({ minX: bb.minX, minY: bb.minY, maxX: bb.maxX, maxY: bb.maxY });
      if (bb.minX < bminX) bminX = bb.minX;
      if (bb.minY < bminY) bminY = bb.minY;
      if (bb.maxX > bmaxX) bmaxX = bb.maxX;
      if (bb.maxY > bmaxY) bmaxY = bb.maxY;
    }
  }
  if (!isFinite(bminX)) { bminX = 0; bminY = 0; bmaxX = 1200; bmaxY = 900; }
  const bounds = { minX: bminX, minY: bminY, maxX: bmaxX, maxY: bmaxY };
  const placement = findSafePlacement({ x: pin.x, y: pin.y }, obstacles, bounds, { ownerBox: srcBox });
  const rx = placement.x;
  const ry = placement.y;

  const placed = await eda.sch_SourcePrimitiveComponent.add({ ...base, libraryUuid: SYS, name: ${JSON.stringify(devName)}, x: rx, y: ry, designator });
  if (!placed || !placed.ok) return { ok: false, error: "放置电阻失败: " + JSON.stringify(placed && placed.error) };
  const resistorId = placed.value.primitiveId;

  const rGeom = await eda.sch_SourcePin.getGeometry({ ...base, primitiveId: resistorId });
  if (!rGeom || !rGeom.ok) return { ok: false, error: "读取新电阻引脚失败: " + JSON.stringify(rGeom && rGeom.error) };
  const pins = rGeom.value || [];
  const p1 = pins.find((p) => String(p.pinNumber) === "1") || pins[0];
  const p2 = pins.find((p) => String(p.pinNumber) === "2") || pins[1];
  if (!p1 || !p2) return { ok: false, error: "新电阻没有两个引脚" };

  // 写值
  const detail = await eda.sch_SourcePrimitiveComponent.get({ ...base, primitiveId: resistorId });
  if (detail && detail.ok) {
    const reserve = ${JSON.stringify(RESERVED_KEYS)};
    const merged = {};
    for (const key of Object.keys(detail.value.properties || {})) {
      if (reserve.indexOf(key) >= 0 || key === "Designator") continue;
      merged[key] = detail.value.properties[key];
    }
    merged.Value = ${JSON.stringify(value)};
    merged.Name = ${JSON.stringify(value)};
    ${lcsc ? `merged["Supplier Part"] = ${JSON.stringify(lcsc)}; merged["LCSC Part Name"] = ${JSON.stringify(lcscName)}; merged["JLCPCB Part Class"] = "Basic Part";` : ""}
    await eda.sch_SourcePrimitiveComponent.update({ ...base, primitiveId: resistorId, properties: merged });
  }

  // 连线：pin -> 电阻 p1（沿排版算法选出的避障折线，末端对齐实际引脚坐标）；电阻 p2 -> 网络符号
  const route = [];
  const planned = placement.route && placement.route.length >= 2 ? placement.route : [];
  if (planned.length >= 2) {
    for (const pt of planned) route.push([pt.x, pt.y]);
    const lastPlanned = planned[planned.length - 1];
    route[route.length - 1] = [p1.x, p1.y];
    const prev = route[route.length - 2];
    if (prev && lastPlanned) {
      if (prev[0] === lastPlanned.x) prev[0] = p1.x;
      else if (prev[1] === lastPlanned.y) prev[1] = p1.y;
    }
  } else {
    route.push([pin.x, pin.y]);
    if (pin.y !== p1.y) route.push([pin.x, p1.y]);
    route.push([p1.x, p1.y]);
  }
  const dedup = route.filter((pt, i) => i === 0 || pt[0] !== route[i - 1][0] || pt[1] !== route[i - 1][1]);
  const wireA = await eda.sch_SourcePrimitiveWire.add({ ...base, line: dedup, net: netHint || undefined });
  if (!wireA || !wireA.ok) return { ok: false, error: "连线失败: " + JSON.stringify(wireA && wireA.error) };

  const flagX = p2.x;
  const flagY = p2.y + 20;
  const wireB = await eda.sch_SourcePrimitiveWire.add({ ...base, line: [[p2.x, p2.y], [p2.x, flagY]] });
  if (!wireB || !wireB.ok) return { ok: false, error: "连线 2 失败: " + JSON.stringify(wireB && wireB.error) };

  const flag = await eda.sch_SourcePrimitiveComponent.addNetFlag({ ...base, type: flagType, net: ${JSON.stringify(powerNet || netHint || "GND")}, x: flagX, y: flagY, rotation: 0 });
  if (!flag || !flag.ok) return { ok: false, error: "网络符号失败: " + JSON.stringify(flag && flag.error) };${SAVE}
  // 保存后读回校验位号是否重名
  const readback = (await eda.sch_PrimitiveComponent.getAll(undefined, true)) || [];
  const dup = readback.filter((c) => c.getState_Designator() === designator).length;
  if (dup > 1) return { ok: false, error: "保存后位号重名校验失败：" + designator + " 出现 " + dup + " 次" };
  return { ok: true, designator, duplicateDesignators: dup, resistorId, pin1: p1, pin2: p2, sourcePin: { x: pin.x, y: pin.y }, wireA: wireA.value, flag: flag.value,
    layout: { x: rx, y: ry, score: placement.score, routeCollisions: placement.routeCollisions, obstacleCount: obstacles.length, bounds } };
}
return await main();`;
}

/** 导出修改前后截图（PNG 落到指定目录）。 */
export function buildScreenshotScript(fileName: string, dirUri: string): string {
  return `async function main() {${PRELUDE}
  const png = await eda.sch_ManufactureData.getPngFile({ fileName: ${JSON.stringify(fileName)} });
  if (!png) return { ok: false, error: "导出 PNG 失败" };
  const saved = await eda.sys_FileSystem.saveFileToFileSystem(${JSON.stringify(dirUri)}, png, ${JSON.stringify(fileName + ".png")});
  return { ok: !!saved, path: ${JSON.stringify(dirUri)} + ${JSON.stringify(fileName + ".png")} };
}
return await main();`;
}

/**
 * 修改后把原理图变更同步到 PCB。
 *
 * 官方无头安全入口（doc api 查证）：
 *   打开并激活 PCB 文档 → eda.pcb_Document.importChanges(undefined, true)
 * force=true 跳过确认并等待导入完成；随后回读 PCB 器件位号核对新增器件。
 * 若工程没有 PCB 或该调用返回 false/异常，调用方降级为“待同步更新 PCB”。
 */
export function buildPcbSyncScript(expectedDesignators: string[] = []): string {
  return `async function main() {${PRELUDE}
  const syncBoards = await eda.dmt_Board.getAllBoardsInfo();
  const syncBoard = (syncBoards || [])[0];
  if (!syncBoard || !syncBoard.pcb) return { ok: false, error: "工程里没有 PCB" };
  const pcbTab = await eda.dmt_EditorControl.openDocument(syncBoard.pcb.uuid);
  if (!pcbTab) return { ok: false, error: "打开 PCB 文档失败" };
  await eda.dmt_EditorControl.waitForDocumentReady(pcbTab, 120000).catch(() => {});
  await sleep(500);
  let activated = true;
  try { activated = await eda.dmt_EditorControl.activateDocument(pcbTab); } catch (e) { activated = false; }
  if (!activated) return { ok: false, error: "激活 PCB 文档失败" };
  let imported = false;
  try {
    imported = await eda.pcb_Document.importChanges(undefined, true);
  } catch (e) {
    return { ok: false, error: "importChanges 异常: " + String((e && e.message) || e) };
  }
  if (!imported) return { ok: false, error: "pcb_Document.importChanges 返回 false" };
  await eda.pcb_Document.save().catch(() => {});
  const syncExpected = ${JSON.stringify(expectedDesignators)};
  let syncDesignators = [];
  let syncMissing = syncExpected;
  const syncDeadline = Date.now() + 20000;
  while (Date.now() < syncDeadline) {
    const syncComps = (await eda.pcb_PrimitiveComponent.getAll()) || [];
    syncDesignators = [];
    for (const c of syncComps) { try { syncDesignators.push(c.getState_Designator()); } catch (e) {} }
    syncMissing = syncExpected.filter((d) => syncDesignators.indexOf(d) < 0);
    if (syncMissing.length === 0) break;
    await sleep(800);
  }
  await eda.pcb_Document.save().catch(() => {});
  return { ok: true, imported: true, pcbComponents: syncDesignators.length, designators: syncDesignators, missingExpected: syncMissing };
}
return await main();`;
}
