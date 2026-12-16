/**
 * 本地 OpenAI 兼容 mock 服务（仅用于无真实密钥时自测 AI 调用/解析/报告链路）。
 * 启动：npx tsx scripts/mock-ai-server.ts [port=8787]
 * 然后在另一个 shell（PowerShell）：
 *   $env:AI_BASE_URL="http://127.0.0.1:8787/v1"; $env:AI_API_KEY="mock"; $env:AI_MODEL="mock-vl"
 *   npm run ai:matrix -- --label "local-mock (self-test)" --note "本地 mock，非真实模型"
 */
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? 8787);

const server = createServer((req, res) => {
  if (req.method !== "POST" || !/\/chat\/completions$/.test(req.url ?? "")) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
    return;
  }
  let body = "";
  req.on("data", (chunk: Buffer) => {
    body += chunk.toString("utf8");
  });
  req.on("end", () => {
    let payload: { model?: string; messages?: Array<{ role?: string; content?: unknown }> } = {};
    try {
      payload = JSON.parse(body) as typeof payload;
    } catch {
      // 忽略解析失败，仍返回合法结构
    }
    const system = payload.messages?.[0]?.content;
    const systemText = typeof system === "string" ? system : "";
    const isVision = systemText.includes("复核由自动化 ECO 修改后的原理图截图");
    const content = isVision
      ? JSON.stringify({
          summary: "mock 视觉复核：版面整体可读（本地 mock 自动生成，仅验证链路）",
          issues: [{ severity: "info", description: "mock 版面提示：无真实模型判断", location: "左上/右下（mock）" }],
        })
      : JSON.stringify({
          summary: "mock 语义审图：仅验证请求/解析/报告渲染链路，不代表真实模型结论",
          risks: [
            {
              title: "mock 风险：电源域检查示例",
              severity: "warn",
              designators: ["R1"],
              explanation: "本地 mock 生成的固定风险条目，用于验证报告 AI 板块渲染。",
              suggestion: "接入真实模型后请以真实输出为准。",
            },
          ],
        });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "mock-chatcmpl-1",
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: payload.model ?? "mock-vl",
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
      }),
    );
  });
});

server.listen(port, "127.0.0.1", () => {
  process.stdout.write(`[mock-ai] listening on http://127.0.0.1:${String(port)}/v1/chat/completions\n`);
});
