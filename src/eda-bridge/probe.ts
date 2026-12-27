/**
 * Phase 0 连通探针：
 *   1) doctor / mode query   —— 确认 bridge 可用、运行模式
 *   2) open --headless       —— 打开 .eprj3 工程，拿 sessionId
 *   3) invoke --code-file    —— 在编辑器内执行最小 JS，读工程名 / 图页 / 器件数
 *   4) session close --destroy —— 关闭自己创建的会话
 *
 * 输出为单个 JSON 对象；任何一步失败都以 { ok:false, stage, error } 退出（exit 1）。
 *
 * 用法：
 *   npm run probe
 *   npm run probe -- --project "C:/path/to/X.eprj3"
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { callCli, ensureCliPath, invokeEditor, runCli, type DoctorResult, type OpenResult } from "./cli.js";
import { loadDotEnv } from "../agent/dotenv.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..");

const DEFAULT_PROJECT = path.join(REPO_ROOT, "_test", "demo", "示例工程_快速入门.eprj3");

/** 当前执行阶段，仅用于失败时定位问题。 */
let currentStage = "resolve-cli";

interface EditorProbe {
  editorVersion: string;
  isClient: boolean;
  isHalfOfflineMode: boolean;
  project: {
    uuid: string;
    name: string;
    friendlyName: string;
    itemType: string;
  };
  documents: Array<{ itemType: string; name: string; pageCount: number | null }>;
  schematicPages: Array<{ name: string; uuid: string }>;
  openedPages: string[];
  partCount: number;
}

/** 在编辑器里执行的最小 JS：只用已实测存在的 API（v4.1.128）。 */
const PROBE_SOURCE = `
// open 返回时工程尚未加载完，必须轮询等待（实测：立刻调用 getCurrentProjectInfo 会返回 undefined）
const deadline = Date.now() + 60000;
let project;
while (Date.now() < deadline) {
  try { await eda.dmt_Project.waitForReady(); } catch (error) { /* 工程未就绪时该调用可能抛错 */ }
  project = await eda.dmt_Project.getCurrentProjectInfo();
  if (project) break;
  await new Promise(function (resolve) { setTimeout(resolve, 250); });
}
if (!project) throw new Error("PROJECT_NOT_OPEN: getCurrentProjectInfo() returned undefined after 60s");

const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
const openedPages = [];
for (const page of pages) {
  const tabId = await eda.dmt_EditorControl.openDocument(page.uuid);
  if (tabId) {
    await eda.dmt_EditorControl.waitForDocumentReady(page.uuid, 30000);
    openedPages.push(page.name);
  }
}

const parts = await eda.sch_PrimitiveComponent.getAll("part", true);
const components = Array.isArray(parts) ? parts : [];

return {
  editorVersion: String(eda.sys_Environment.getEditorCurrentVersion()),
  isClient: eda.sys_Environment.isClient(),
  isHalfOfflineMode: eda.sys_Environment.isHalfOfflineMode(),
  project: {
    uuid: project.uuid,
    name: project.name,
    friendlyName: project.friendlyName,
    itemType: project.itemType
  },
  documents: (project.data || []).map(function (doc) {
    return {
      itemType: doc.itemType,
      name: doc.name,
      pageCount: Array.isArray(doc.page) ? doc.page.length : null
    };
  }),
  schematicPages: pages.map(function (page) { return { name: page.name, uuid: page.uuid }; }),
  openedPages: openedPages,
  partCount: components.length
};
`;

function parseArgs(argv: readonly string[]): { project: string; keepSession: boolean } {
  let project = DEFAULT_PROJECT;
  let keepSession = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--project") {
      const next = argv[i + 1];
      if (!next) throw new Error("--project 需要一个 .eprj3 路径");
      project = path.resolve(next);
      i += 1;
    } else if (arg === "--keep-session") {
      keepSession = true;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return { project, keepSession };
}

async function main(): Promise<void> {
  loadDotEnv();
  const { project, keepSession } = parseArgs(process.argv.slice(2));
  const cliPath = await ensureCliPath();
  const projectArg = project.replaceAll("\\", "/");

  // 0) CLI 自身是否可执行（--help 头部带产品名与版本）
  const help = await runCli(cliPath, ["--help"], 30_000);
  const header =
    help.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  if (!/JLCEDA Pro|EasyEDA Pro/.test(header)) {
    throw new Error(`CLI 无法运行或版本头不匹配：${header || help.stderr || "无输出"}`);
  }

  // 1) bridge 与运行模式
  currentStage = "doctor";
  const doctor = await callCli<DoctorResult>(cliPath, ["doctor"], 30_000);
  const mode = await callCli<{ mode: string }>(cliPath, ["mode", "query"], 30_000);

  // 2) 打开工程
  currentStage = "open";
  const opened = await callCli<OpenResult>(cliPath, ["open", "--path", projectArg, "--headless", "true"], 180_000);

  // 3) 编辑器内执行探针
  currentStage = "invoke";
  const tmpDir = path.join(REPO_ROOT, "data", "tmp");
  mkdirSync(tmpDir, { recursive: true });
  const codeFile = path.join(tmpDir, "probe-invoke.js");
  writeFileSync(codeFile, PROBE_SOURCE, "utf8");
  const editor = await invokeEditor<EditorProbe>(cliPath, opened.sessionId, codeFile.replaceAll("\\", "/"), {
    timeoutMs: 120_000,
  });

  // 4) 关闭自己创建的会话
  currentStage = "close-session";
  let closed = false;
  if (!keepSession) {
    await callCli<unknown>(cliPath, ["session", "close", "--session", opened.sessionId, "--destroy"], 60_000);
    closed = true;
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        cli: { path: cliPath, version: header },
        doctor,
        mode,
        open: opened,
        editor,
        closed,
      },
      null,
      2,
    ),
  );
}

main().catch((error: unknown) => {
  const err = error as { message?: string; code?: string };
  console.log(
    JSON.stringify(
      {
        ok: false,
        stage: currentStage,
        error: { code: err.code ?? "PROBE_FAILED", message: err.message ?? String(error) },
      },
      null,
      2,
    ),
  );
  process.exitCode = 1;
});
