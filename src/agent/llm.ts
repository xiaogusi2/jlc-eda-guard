/**
 * 最小 OpenAI 兼容 Chat Completions 客户端（仅用 Node 内置 fetch，无第三方依赖）。
 *
 * 环境变量：
 *   AI_BASE_URL  例如 https://api.deepseek.com（或带 /v1）
 *   AI_API_KEY   必填才会启用；为空时调用方走纯本地确定性兜底
 *   AI_MODEL     例如 deepseek-chat / qwen-plus / claude... / gemini... / 本地模型名
 */

export interface AiConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export function resolveAiConfig(env: NodeJS.ProcessEnv = process.env): AiConfig | null {
  const apiKey = (env.AI_API_KEY ?? "").trim();
  if (!apiKey) return null;
  const baseUrl = (env.AI_BASE_URL ?? "https://api.openai.com/v1").trim().replace(/\/+$/, "");
  const model = (env.AI_MODEL ?? "gpt-4o-mini").trim();
  if (!baseUrl || !model) return null;
  return { baseUrl, apiKey, model };
}

export function endpointOf(baseUrl: string): string {
  if (/\/chat\/completions$/.test(baseUrl)) return baseUrl;
  return `${baseUrl}/chat/completions`;
}

export interface TextPart {
  type: "text";
  text: string;
}

export interface ImagePart {
  type: "image_url";
  image_url: { url: string };
}

export type ContentPart = TextPart | ImagePart;

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | ContentPart[] | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ChatResult {
  content: string;
  toolCalls: ToolCall[];
  finishReason: string;
  rawUsage?: unknown;
}

export interface ChatRequestOptions {
  model?: string;
  tools?: ToolDefinition[];
  temperature?: number;
  timeoutMs?: number;
  maxTokens?: number;
}

export class AiError extends Error {}

/** 调用一次 chat/completions；失败抛出 AiError（调用方负责优雅降级）。 */
export async function chatCompletion(
  messages: ChatMessage[],
  options: ChatRequestOptions = {},
  config: AiConfig | null = resolveAiConfig(),
): Promise<ChatResult> {
  if (!config) throw new AiError("未配置 AI_API_KEY（纯本地确定性模式）");
  const body: Record<string, unknown> = {
    model: options.model ?? config.model,
    messages,
    temperature: options.temperature ?? 0.2,
  };
  if (options.tools && options.tools.length > 0) {
    body["tools"] = options.tools;
    body["tool_choice"] = "auto";
  }
  if (typeof options.maxTokens === "number") body["max_tokens"] = options.maxTokens;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 120_000);
  try {
    const response = await fetch(endpointOf(config.baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new AiError(`AI 接口 HTTP ${String(response.status)}：${text.slice(0, 300)}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new AiError(`AI 返回不是合法 JSON：${text.slice(0, 200)}`);
    }
    const choice = (parsed as { choices?: Array<{ message?: Record<string, unknown>; finish_reason?: string }> }).choices?.[0];
    if (!choice || !choice.message) throw new AiError("AI 返回缺少 choices[0].message");
    const rawContent = choice.message["content"];
    let content = "";
    if (typeof rawContent === "string") content = rawContent;
    else if (Array.isArray(rawContent)) {
      content = rawContent
        .map((part) => (typeof part === "string" ? part : typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
        .join("");
    }
    const rawToolCalls = choice.message["tool_calls"];
    const toolCalls: ToolCall[] = Array.isArray(rawToolCalls)
      ? rawToolCalls.map((call) => {
          const c = call as { id?: string; function?: { name?: string; arguments?: string } };
          return {
            id: c.id ?? `call_${Math.random().toString(36).slice(2)}`,
            type: "function" as const,
            function: { name: c.function?.name ?? "", arguments: c.function?.arguments ?? "{}" },
          };
        })
      : [];
    return {
      content,
      toolCalls,
      finishReason: typeof choice.finish_reason === "string" ? choice.finish_reason : "",
    };
  } catch (error) {
    if (error instanceof AiError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new AiError(message);
  } finally {
    clearTimeout(timer);
  }
}

/** 从模型文本里稳健地抠出 JSON 对象（兼容 ```json 代码块 / 前后说明文字）。 */
export function extractJsonObject<T>(text: string): T | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidates = [fenced?.[1] ?? "", text];
  for (const candidate of candidates) {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start < 0 || end <= start) continue;
    try {
      return JSON.parse(candidate.slice(start, end + 1)) as T;
    } catch {
      // 尝试下一个候选
    }
  }
  return null;
}
