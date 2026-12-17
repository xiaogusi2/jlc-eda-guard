/** OpenAI 兼容 Chat Completions 客户端（mock fetch，不访问网络）。 */
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  AiError,
  chatCompletion,
  endpointOf,
  extractJsonObject,
  resolveAiConfig,
  type AiConfig,
} from "../src/agent/llm.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });
}

const config: AiConfig = { baseUrl: "http://ai.local/v1", apiKey: "test-key", model: "test-model" };

test("resolveAiConfig：缺 AI_API_KEY 返回 null；配置齐全时去尾斜杠并给默认模型", () => {
  assert.equal(resolveAiConfig({}), null);
  assert.equal(resolveAiConfig({ AI_API_KEY: "   " }), null);
  assert.equal(resolveAiConfig({ AI_API_KEY: "k", AI_BASE_URL: "   " }), null);
  const a = resolveAiConfig({ AI_API_KEY: " k " });
  assert.deepEqual(a, { baseUrl: "https://api.openai.com/v1", apiKey: "k", model: "gpt-4o-mini" });
  const b = resolveAiConfig({ AI_API_KEY: "k", AI_BASE_URL: "http://x/v1///", AI_MODEL: "m2" });
  assert.deepEqual(b, { baseUrl: "http://x/v1", apiKey: "k", model: "m2" });
});

test("endpointOf：已带 /chat/completions 不重复拼接", () => {
  assert.equal(endpointOf("https://api.x/v1"), "https://api.x/v1/chat/completions");
  assert.equal(endpointOf("https://api.x/v1/chat/completions"), "https://api.x/v1/chat/completions");
});

test("chatCompletion：POST 请求体/鉴权头正确，解析 content 与 tool_calls", async () => {
  let captured: { url: string; init: RequestInit | undefined } | null = null;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    captured = { url: String(input), init };
    return jsonResponse({
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            content: "hello",
            tool_calls: [{ id: "c1", function: { name: "inspect_project", arguments: '{"project":"x"}' } }],
          },
        },
      ],
    });
  }) as typeof fetch;

  const result = await chatCompletion(
    [{ role: "user", content: "ping" }],
    { maxTokens: 128, tools: [{ type: "function", function: { name: "t", description: "d", parameters: {} } }] },
    config,
  );
  assert.equal(result.content, "hello");
  assert.equal(result.finishReason, "tool_calls");
  assert.equal(result.toolCalls.length, 1);
  assert.equal(result.toolCalls[0]?.function.name, "inspect_project");
  assert.equal(result.toolCalls[0]?.function.arguments, '{"project":"x"}');
  const grabbed = captured as { url: string; init: RequestInit | undefined } | null;
  assert.ok(grabbed);
  assert.equal(grabbed.url, "http://ai.local/v1/chat/completions");
  assert.equal(grabbed.init?.method, "POST");
  assert.equal((grabbed.init?.headers as Record<string, string>)["Authorization"], "Bearer test-key");
  const body = JSON.parse(String(grabbed.init?.body)) as Record<string, unknown>;
  assert.equal(body["model"], "test-model");
  assert.equal(body["temperature"], 0.2);
  assert.equal(body["max_tokens"], 128);
  assert.equal(body["tool_choice"], "auto");
  assert.equal((body["tools"] as unknown[]).length, 1);
});

test("chatCompletion：数组 content 合并为字符串；缺工具调用返回空数组", async () => {
  globalThis.fetch = (async () =>
    jsonResponse({
      choices: [{ message: { content: [{ type: "text", text: "a" }, { text: "b" }, "c"], finish_reason: "stop" } }],
    })) as typeof fetch;
  const result = await chatCompletion([{ role: "user", content: "x" }], {}, config);
  assert.equal(result.content, "abc");
  assert.deepEqual(result.toolCalls, []);
});

test("chatCompletion：HTTP 非 2xx / 非 JSON / 缺 choices / 网络错误均抛 AiError", async () => {
  globalThis.fetch = (async () => new Response("bad gateway", { status: 502 })) as typeof fetch;
  await assert.rejects(
    () => chatCompletion([{ role: "user", content: "x" }], {}, config),
    (err: unknown) => err instanceof AiError && /HTTP 502/.test(err.message),
  );

  globalThis.fetch = (async () => new Response("not-json", { status: 200 })) as typeof fetch;
  await assert.rejects(
    () => chatCompletion([{ role: "user", content: "x" }], {}, config),
    (err: unknown) => err instanceof AiError && /不是合法 JSON/.test(err.message),
  );

  globalThis.fetch = (async () => jsonResponse({ choices: [] })) as typeof fetch;
  await assert.rejects(
    () => chatCompletion([{ role: "user", content: "x" }], {}, config),
    (err: unknown) => err instanceof AiError && /缺少 choices/.test(err.message),
  );

  globalThis.fetch = (async () => {
    throw new Error("network down");
  }) as typeof fetch;
  await assert.rejects(
    () => chatCompletion([{ role: "user", content: "x" }], {}, config),
    (err: unknown) => err instanceof AiError && /network down/.test(err.message),
  );
});

test("chatCompletion：未配置 API Key 抛 AiError", async () => {
  await assert.rejects(
    () => chatCompletion([{ role: "user", content: "x" }], {}, null),
    (err: unknown) => err instanceof AiError && /未配置 AI_API_KEY/.test(err.message),
  );
});

test("extractJsonObject：支持 ```json 代码块与前后说明文字", () => {
  assert.deepEqual(extractJsonObject('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJsonObject('说明如下：{"b":{"c":2}} 完'), { b: { c: 2 } });
  assert.equal(extractJsonObject("没有 JSON"), null);
  assert.equal(extractJsonObject("{bad json}"), null);
});
