/** CLI stdout JSON envelope 解析（纯函数，不启动 EDA）。 */
import test from "node:test";
import assert from "node:assert/strict";
import { extractJsonObject } from "../src/eda-bridge/cli.js";

test("extractJsonObject：末尾日志 JSON 不会被误当作结果，仍返回带布尔 ok 的 envelope", () => {
  const out = '{"ok":true,"result":{"x":1}}\n{"level":"info","msg":"saved"}';
  assert.deepEqual(JSON.parse(extractJsonObject(out) ?? "null"), { ok: true, result: { x: 1 } });
});

test("extractJsonObject：多行前导日志 + envelope 在中间 + 末尾日志", () => {
  const out = 'starting...\n{"ok":false,"error":{"code":"E","message":"m"}}\n{"level":"info","msg":"bye"}';
  assert.deepEqual(JSON.parse(extractJsonObject(out) ?? "null"), { ok: false, error: { code: "E", message: "m" } });
});

test("extractJsonObject：整段合法 JSON 直接返回，非 JSON 返回 null", () => {
  assert.deepEqual(JSON.parse(extractJsonObject('{"ok":true,"result":1}') ?? "null"), { ok: true, result: 1 });
  assert.equal(extractJsonObject("no json here"), null);
  assert.equal(extractJsonObject(""), null);
});

test("extractJsonObject：花括号平衡扫描遇到含转义/字符串花括号的对象仍能取到含 ok 的 envelope", () => {
  const out = 'prefix {"ok":true,"result":{"text":"a } b { c"}} suffix {"level":"info"}';
  const parsed = JSON.parse(extractJsonObject(out) ?? "null") as { ok?: boolean; result?: { text?: string } };
  assert.equal(parsed.ok, true);
  assert.equal(parsed.result?.text, "a } b { c");
});
