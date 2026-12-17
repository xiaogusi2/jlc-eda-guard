/**
 * 一键 AI 联调脚本（不硬编码任何工程路径）：
 *   npm run ai:check -- --project _test/protocol-fixture/示例工程_快速入门.eprj3 [--desc "重点看 I2C"] [--out-dir dir] [--no-vision]
 *
 * 需要先在环境变量或 .env 中配置 AI_BASE_URL / AI_API_KEY / AI_MODEL。
 * 实际执行：src/cli/copilot.ts --ai-check（语义审图 + 原理图截图视觉复核，不修改工程）。
 */
import { spawnSync } from "node:child_process";

/** 用法示例：
 *   npm run ai:check -- --project _test/protocol-fixture/示例工程_快速入门.eprj3
 * 环境变量：AI_BASE_URL / AI_API_KEY / AI_MODEL（可写在 .env）。
 */

const args = process.argv.slice(2);
const hasProject = args.some((arg) => arg === "--project" || arg === "-p");
if (args.includes("--help") || args.includes("-h")) {
  console.log("用法: npm run ai:check -- --project <path.eprj3> [--desc 问题] [--out-dir 目录] [--no-vision] [--no-cache]");
  process.exit(0);
}
if (!hasProject) {
  console.error("缺少 --project <path.eprj3>。示例：npm run ai:check -- --project _test/protocol-fixture/示例工程_快速入门.eprj3");
  process.exit(1);
}

const result = spawnSync(
  process.execPath,
  ["--import", "tsx", "src/cli/copilot.ts", "--ai-check", ...args],
  { stdio: "inherit" },
);
process.exit(result.status ?? 1);
