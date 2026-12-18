/** MCP 写入门禁、快速请求识别、工具描述与版本号（纯函数/handler 级，不启动 EDA）。 */
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SERVER_INFO, TOOLS, applyWriteAllowed, callTool, isFastRequest } from "../src/mcp/server.js";

const originalAllow = process.env["JLC_EDA_ALLOW_APPLY"];
afterEach(() => {
  if (originalAllow === undefined) delete process.env["JLC_EDA_ALLOW_APPLY"];
  else process.env["JLC_EDA_ALLOW_APPLY"] = originalAllow;
});

test("applyWriteAllowed：默认关闭，仅 JLC_EDA_ALLOW_APPLY=1（或 --allow-apply）开启", () => {
  delete process.env["JLC_EDA_ALLOW_APPLY"];
  assert.equal(applyWriteAllowed(), false);
  process.env["JLC_EDA_ALLOW_APPLY"] = "0";
  assert.equal(applyWriteAllowed(), false);
  process.env["JLC_EDA_ALLOW_APPLY"] = "true";
  assert.equal(applyWriteAllowed(), false);
  process.env["JLC_EDA_ALLOW_APPLY"] = "1";
  assert.equal(applyWriteAllowed(), true);
});

test("apply_eco：未开启写入时无论参数如何都拒绝，不生成备份、不改工程", async () => {
  delete process.env["JLC_EDA_ALLOW_APPLY"];
  const dir = mkdtempSync(join(tmpdir(), "jlc-mcp-"));
  const project = join(dir, "proj.eprj3");
  writeFileSync(project, '{"original":true}', "utf8");
  await assert.rejects(
    () => callTool("apply_eco", { project, confirm: true, autoValues: true, includeCircuitRepair: true }),
    /已禁用写入，只能调用 plan_eco 预览/,
  );
  assert.equal(readFileSync(project, "utf8"), '{"original":true}');
  rmSync(dir, { recursive: true, force: true });
});

test("apply_eco：写入开启但 confirm 不为 true 时仍拒绝", async () => {
  process.env["JLC_EDA_ALLOW_APPLY"] = "1";
  const dir = mkdtempSync(join(tmpdir(), "jlc-mcp-"));
  const project = join(dir, "proj.eprj3");
  writeFileSync(project, "{}", "utf8");
  await assert.rejects(
    () => callTool("apply_eco", { project, confirm: "yes" }),
    /必须显式传 confirm=true/,
  );
  rmSync(dir, { recursive: true, force: true });
});

test("isFastRequest：协议控制类请求不排队，执行类请求排队，非法 JSON 立即处理", () => {
  assert.equal(isFastRequest(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" })), true);
  assert.equal(isFastRequest(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" })), true);
  assert.equal(isFastRequest(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" })), true);
  assert.equal(isFastRequest(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })), true);
  assert.equal(isFastRequest(JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call" })), false);
  assert.equal(isFastRequest("{broken"), true);
});

test("MCP 元数据：版本来自 package.json，工具清单包含 6 个工具且 apply_eco 描述说明写入门禁", () => {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as { version: string };
  assert.equal(SERVER_INFO.name, "jlc-eda-guard");
  assert.equal(SERVER_INFO.version, pkg.version);

  const names = TOOLS.map((tool) => tool.name);
  assert.deepEqual(names, ["inspect_project", "run_rules", "audit_bom", "plan_eco", "apply_eco", "explain_project"]);
  const apply = TOOLS.find((tool) => tool.name === "apply_eco");
  assert.ok(apply);
  assert.match(JSON.stringify(apply), /JLC_EDA_ALLOW_APPLY/);
  assert.match(JSON.stringify(apply), /JLC_EDA_ALLOW_WIDE_BACKUP/);
  assert.doesNotMatch(JSON.stringify(apply), /forceBackup/);
  assert.match(JSON.stringify(apply), /confirm/);
});
