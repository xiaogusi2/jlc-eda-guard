/**
 * 多图页兼容性验证：
 *   复制 demo 工程到 _test/multipage → 用官方 API 复制一页原理图 → 导出截图（应返回 ZIP）
 *   → 校验 takeScreenshot 自动解压出逐页 PNG 并返回首页 → 用首页生成 report.html（不崩溃）。
 * 用法：npx tsx scripts/test-multipage.ts
 */
import { cpSync, existsSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { LcedaClient } from "../src/eda-bridge/client.js";
import { takeScreenshot } from "../src/eco/apply.js";
import { renderHtmlReport } from "../src/report/html.js";
import { buildReport } from "../src/report/markdown.js";
import { inspectProject } from "../src/core/pipeline.js";
import { analyzeProject } from "../src/agent/explain.js";

const DEMO = "_test/demo";
const DEST = "_test/multipage";
const MANIFEST = "示例工程_快速入门.eprj3";
const PROJECT = resolve(join(DEST, MANIFEST)).replace(/\\/g, "/");

rmSync(DEST, { recursive: true, force: true });
cpSync(DEMO, DEST, { recursive: true });

const script = `
  async function main() {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let info = null;
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      try { await eda.dmt_Project.waitForReady(); } catch (e) {}
      try { info = await eda.dmt_Project.getCurrentProjectInfo(); } catch (e) { info = null; }
      if (info) break;
      await sleep(250);
    }
    if (!info) return { ok: false, error: "project not ready" };
    const schematics = await eda.dmt_Schematic.getAllSchematicsInfo();
    const schematic = (schematics || [])[0];
    if (!schematic) return { ok: false, error: "no schematics" };
    const copied = await eda.dmt_Schematic.createSchematicPage(schematic.uuid);
    await eda.dmt_Project.waitForReady().catch(() => false);
    await eda.sch_Document.save();
    await eda.sch_SourceDocument.waitForPersistReady().catch(() => {});
    await eda.sch_Document.waitForAllDocsConsistent().catch(() => {});
    await sleep(500);
    const after = await eda.dmt_Schematic.getAllSchematicPagesInfo();
    return { ok: true, schematic: schematic.name, newPageUuid: copied, pages: (after || []).map((p) => ({ name: p.name, uuid: p.uuid })) };
  }
  return await main();
`;

const client = new LcedaClient();
const shotDir = resolve("data/tmp/multipage");
let shotPath: string | null = null;
let copyResult: unknown = null;
await client.withSession(PROJECT, async (session) => {
  copyResult = await client.invoke(session, script, { tag: "multipage-copy", timeoutMs: 180_000 });
  shotPath = await takeScreenshot(client, session, shotDir, "multi");
});
console.log("copy:", JSON.stringify(copyResult));
console.log("shotPath:", shotPath);

const outcome = await inspectProject(client, PROJECT, { noCache: true });
const report = buildReport(outcome.ir, outcome.run, outcome.bom);
const consultation = analyzeProject({ projectPath: PROJECT, run: outcome.run, bom: outcome.bom, plan: null });
const html = renderHtmlReport({ before: report, consultation, screenshots: { before: shotPath }, generatedAt: new Date().toISOString() });
const htmlPath = resolve("data/tmp/multipage/report.html");
import { writeFileSync, readdirSync } from "node:fs";
writeFileSync(htmlPath, html, "utf8");
console.log("htmlPath:", htmlPath, "bytes:", Buffer.byteLength(html, "utf8"));
const pagesDir = join(shotDir, "multi-pages");
if (existsSync(pagesDir)) {
  console.log("pagesDir:", pagesDir, JSON.stringify(readdirSync(pagesDir).map((f) => ({ f, size: statSync(join(pagesDir, f)).size }))));
}
const zipFile = join(shotDir, "multi-pages.zip");
if (existsSync(zipFile)) console.log("zipFile:", zipFile, "bytes:", statSync(zipFile).size);
console.log("embeddedPng:", html.includes("data:image/png;base64,"), "hasZipBase64:", /data:image\/png;base64,UEsDB/.test(html));
