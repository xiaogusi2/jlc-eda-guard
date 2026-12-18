/** AI 语义审图/视觉复核：mock fetch，验证降级、简报截断标记、未知位号过滤。 */
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProjectBrief, semanticReview, visionReview } from "../src/agent/ai.js";
import { auditBom } from "../src/bom/audit.js";
import { runRules } from "../src/rules/index.js";
import { makeComponent, makeIR } from "./helpers.js";

const originalFetch = globalThis.fetch;
const originalEnv = {
  AI_API_KEY: process.env["AI_API_KEY"],
  AI_BASE_URL: process.env["AI_BASE_URL"],
  AI_MODEL: process.env["AI_MODEL"],
};

function setAiEnv(on: boolean): void {
  if (on) {
    process.env["AI_API_KEY"] = "test-key";
    process.env["AI_BASE_URL"] = "http://ai.local/v1";
    process.env["AI_MODEL"] = "test-model";
  } else {
    delete process.env["AI_API_KEY"];
    delete process.env["AI_BASE_URL"];
    delete process.env["AI_MODEL"];
  }
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function aiResponse(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

test("buildProjectBrief：网络/引脚截断写入 meta.truncated 与 omittedNetPinCount", () => {
  const wires = Array.from({ length: 81 }, (_, i) => `N${i}`);
  const nets = [
    { name: "BIG", connections: Array.from({ length: 35 }, (_, i) => ({ ref: `U${i}.1`, designator: `U${i}`, pinNumber: "1", pinName: "P" })) },
    ...wires.map((name) => ({ name, connections: [{ ref: "U0.2", designator: "U0", pinNumber: "2", pinName: "Q" }] })),
  ];
  const ir = makeIR({ nets });
  const brief = JSON.parse(buildProjectBrief(ir, runRules(ir), auditBom(ir))) as {
    meta: { truncated: boolean; omittedNets: number; omittedPins: number; omittedNetPinCount: number };
  };
  assert.equal(brief.meta.truncated, true);
  assert.equal(brief.meta.omittedNets, 82 - 80);
  assert.equal(brief.meta.omittedPins, 5);
  assert.equal(brief.meta.omittedNetPinCount, 7);

  const small = makeIR({ nets: [{ name: "SDA", connections: [{ ref: "U1.1", designator: "U1", pinNumber: "1", pinName: "SDA" }] }] });
  const smallBrief = JSON.parse(buildProjectBrief(small, runRules(small), auditBom(small))) as {
    meta: { truncated: boolean; omittedNetPinCount: number };
  };
  assert.equal(smallBrief.meta.truncated, false);
  assert.equal(smallBrief.meta.omittedNetPinCount, 0);
});

test("semanticReview：过滤未知位号、非法位号降级为文本、保留合法风险", async () => {
  setAiEnv(true);
  const ir = makeIR({ components: [makeComponent({ designator: "R1", kind: "resistor", value: "10k", footprint: "R0402" })] });
  const run = runRules(ir);
  const bom = auditBom(ir);
  globalThis.fetch = (async () =>
    aiResponse(
      JSON.stringify({
        summary: "总体诊断",
        risks: [
          { title: "合法风险", severity: "warn", designators: ["R1", "Z9"], explanation: "e", suggestion: "s" },
          { title: "空位号", severity: "error", designators: [], explanation: "缺少位号的风险" },
          { title: "全未知", severity: "info", designators: ["Q5"], explanation: "不在工程里的风险" },
        ],
      }),
    )) as typeof fetch;
  const result = await semanticReview({ ir, run, bom });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.risks.length, 1);
  assert.deepEqual(result.risks[0]?.designators, ["R1"]);
  assert.deepEqual(result.ignoredDesignators, ["Z9", "Q5"]);
  assert.ok(result.notes?.some((n) => /未知位号 Z9、Q5/.test(n)));
  assert.ok(result.notes?.some((n) => /缺少合法位号.*降级/.test(n)));
  assert.ok(result.notes?.some((n) => /均不在当前工程中/.test(n)));
});

test("semanticReview：简报超过 60,000 字符时截断并标记 prompt / 结果", async () => {
  setAiEnv(true);
  const components = Array.from({ length: 800 }, (_, i) =>
    makeComponent({ designator: `R${i}`, kind: "resistor", name: "N".repeat(80), value: "V".repeat(80), footprint: "0402" }),
  );
  const ir = makeIR({ components });
  const run = runRules(ir);
  const bom = auditBom(ir);
  const brief = buildProjectBrief(ir, run, bom);
  assert.ok(brief.length > 60_000);
  let sentBody = "";
  globalThis.fetch = (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    sentBody = String(init?.body ?? "");
    return aiResponse(JSON.stringify({ summary: "ok", risks: [] }));
  }) as typeof fetch;
  const result = await semanticReview({ ir, run, bom });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.truncated, true);
  assert.equal(result.omittedChars, brief.length - 60_000);
  assert.ok(result.notes?.some((n) => /已截断.*省略/.test(n)));
  assert.match(sentBody, /简报已截断/);
});

test("semanticReview：未配置 API Key / HTTP 失败 / 非 JSON 输出均优雅降级", async () => {
  setAiEnv(false);
  const ir = makeIR({ components: [makeComponent({ designator: "R1", kind: "resistor", value: "10k" })] });
  const run = runRules(ir);
  const bom = auditBom(ir);
  const noKey = await semanticReview({ ir, run, bom });
  assert.equal(noKey.ok, false);
  if (!noKey.ok) assert.match(noKey.error, /未配置 AI_API_KEY/);

  setAiEnv(true);
  globalThis.fetch = (async () => new Response("down", { status: 500 })) as typeof fetch;
  const httpFail = await semanticReview({ ir, run, bom });
  assert.equal(httpFail.ok, false);
  if (!httpFail.ok) assert.match(httpFail.error, /HTTP 500/);

  globalThis.fetch = (async () => aiResponse("这不是 JSON")) as typeof fetch;
  const plain = await semanticReview({ ir, run, bom });
  assert.equal(plain.ok, true);
  if (!plain.ok) return;
  assert.ok(plain.parseError);
  assert.equal(plain.summary, "这不是 JSON");
  assert.deepEqual(plain.risks, []);
});

test("visionReview：图片以 data URL 发送并解析问题列表；无可用截图/失败时降级", async () => {
  setAiEnv(true);
  const dir = mkdtempSync(join(tmpdir(), "jlc-ai-"));
  const png = join(dir, "after.png");
  writeFileSync(png, Buffer.from("fake-png-bytes"));
  let sentBody = "";
  globalThis.fetch = (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    sentBody = String(init?.body ?? "");
    return aiResponse(
      JSON.stringify({
        summary: "版面可读",
        issues: [{ severity: "warn", description: "标签压线", location: "右下" }],
      }),
    );
  }) as typeof fetch;
  const ok = await visionReview({ images: [{ path: png, label: "修复后原理图" }], focus: "布局" });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.degraded, false);
    assert.equal(ok.issues.length, 1);
    assert.equal(ok.issues[0]?.severity, "warn");
    assert.deepEqual(ok.images, [png]);
  }
  assert.match(sentBody, /data:image\/png;base64,/);
  assert.match(sentBody, /重点检查：布局/);

  const missing = await visionReview({ images: [{ path: join(dir, "nope.png"), label: "x" }] });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.match(missing.error, /没有可读取的截图/);

  globalThis.fetch = (async () => new Response("bad", { status: 400 })) as typeof fetch;
  const fail = await visionReview({ images: [{ path: png, label: "x" }] });
  assert.equal(fail.ok, false);
  if (!fail.ok) assert.match(fail.error, /视觉复核失败/);
  rmSync(dir, { recursive: true, force: true });
});
