/**
 * 通用截图探针：打开工程 → 导出原理图截图（多图页自动解压取首页）。
 * 用法：npx tsx scripts/screenshot-project.ts <工程.eprj3> [输出目录] [文件名前缀]
 */
import { resolve } from "node:path";
import { LcedaClient } from "../src/eda-bridge/client.js";
import { takeScreenshot } from "../src/eco/apply.js";

const PROJECT = process.argv[2] ?? "_test/protocol-fixture/示例工程_快速入门.eprj3";
const OUT_DIR = process.argv[3] ?? "data/tmp/shots";
const NAME = process.argv[4] ?? "shot";

const client = new LcedaClient();
const result = await client.withSession(resolve(PROJECT), (session) => takeScreenshot(client, session, OUT_DIR, NAME));
console.log(JSON.stringify({ ok: result !== null, path: result }, null, 1));
