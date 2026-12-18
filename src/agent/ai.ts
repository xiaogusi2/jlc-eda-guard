/**
 * 多模型 AI 能力（OpenAI 兼容接口）：
 *   1) 深度语义审图：结合 ProjectIR + 硬规则结果 + BOM 审计，输出通俗中文诊断与硬规则盲区风险
 *   2) 自然语言 Tool Calling 闭环：由调用方提供工具执行器，这里只跑模型/工具对话循环
 *   3) 多模态视觉复核：把导出的 PNG 截图交给视觉模型检查版面可读性，失败即优雅降级
 * 无 AI_API_KEY / 网络失败 / 模型不支持图片时均返回可判定的失败结果，不阻断本地确定性流程。
 */
import { readFileSync } from "node:fs";
import type { ProjectIR } from "../eprj3/types.js";
import type { RuleRunSummary } from "../rules/index.js";
import type { BomAudit } from "../bom/audit.js";
import {
  AiError,
  chatCompletion,
  extractJsonObject,
  resolveAiConfig,
  type ChatMessage,
  type ContentPart,
  type ToolCall,
  type ToolDefinition,
} from "./llm.js";

export interface AiRisk {
  title: string;
  severity: "error" | "warn" | "info";
  designators: string[];
  explanation: string;
  suggestion: string;
}

export interface AiSemanticReview {
  model: string;
  summary: string;
  risks: AiRisk[];
  parseError?: string;
  /** 简报超过上限被截断时为 true */
  truncated?: boolean;
  /** 截断省略的字符数 */
  omittedChars?: number;
  /** 被过滤掉的 AI 未知位号 */
  ignoredDesignators?: string[];
  /** 降级/忽略等说明，渲染到报告 */
  notes?: string[];
}

export interface AiVisionIssue {
  severity: "error" | "warn" | "info";
  description: string;
  location: string;
}

export interface AiVisionReview {
  model: string;
  summary: string;
  issues: AiVisionIssue[];
  images: string[];
  degraded: boolean;
  note?: string;
}

export interface AiFailure {
  ok: false;
  error: string;
}

export type AiResult<T> = ({ ok: true } & T) | AiFailure;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 给模型的工程简报：控制体积，只给诊断必需信息。 */
export function buildProjectBrief(ir: ProjectIR, run: RuleRunSummary, bom: BomAudit): string {
  const components = ir.components.map((c) => ({
    d: c.designator,
    name: c.name,
    value: c.value,
    fp: c.footprint,
    lcsc: c.supplierPart,
    class: c.lcscClass,
    kind: c.kind,
  }));
  const allNets = Object.values(ir.nets);
  const omittedNets = Math.max(0, allNets.length - 80);
  let omittedPins = 0;
  const nets = allNets.slice(0, 80).map((net) => {
    omittedPins += Math.max(0, net.connections.length - 30);
    return { net: net.name, pins: net.connections.slice(0, 30).map((c) => `${c.designator}.${c.pinNumber}(${c.pinName})`) };
  });
  const dataTruncated = omittedNets > 0 || omittedPins > 0;
  const findings = run.findings.map((f) => ({
    rule: f.ruleId,
    severity: f.severity,
    title: f.title,
    message: f.message,
    designators: f.refs.designators,
    nets: f.refs.nets,
  }));
  const bomSummary = {
    itemCount: bom.items.length,
    extendedOrUnknown: bom.items.filter((i) => i.issues.some((x) => x === "EXTENDED_PART" || x === "UNKNOWN_CLASS")).length,
    missingValue: bom.items.filter((i) => i.issues.some((x) => x === "MISSING_VALUE")).length,
    recommendations: bom.items.filter((i) => i.recommendation).slice(0, 20).map((i) => ({
      designator: i.designator,
      from: i.supplierPart,
      to: i.recommendation?.lcsc,
      note: i.recommendation?.reason,
    })),
    estimatedSaving: bom.totals.estimatedChangeoverSaving,
  };
  return JSON.stringify(
    {
      project: ir.projectMeta,
      count: { components: ir.components.length, nets: Object.keys(ir.nets).length },
      meta: { truncated: dataTruncated, omittedNets, omittedPins, omittedNetPinCount: omittedNets + omittedPins },
      components,
      nets,
      findings,
      bom: bomSummary,
    },
    null,
    1,
  );
}

const SEMANTIC_SYSTEM_PROMPT = [
  "你是一名资深硬件工程师，负责原理图设计评审。",
  "已有确定性规则引擎的输出（findings）只覆盖部分机械问题；你的任务是结合网表/器件清单推理硬规则难以覆盖的逻辑风险：",
  "不同电源域电平未转换、芯片配置脚/BOOT/RESET/晶振/去耦配置隐患、Type-C 受电回路的 CC 与 VBUS 保护、I2C 地址冲突/上拉电压、",
  "UART 交叉与方向、连接器引脚保护、电源裕量与功率路径、极性反接、未用引脚处理等。",
  "要求：只根据给定数据推理，不得编造不存在的位号/网络；不确定的写为 risk 并说明假设。",
  "用简洁通俗的中文解释，输出 JSON 对象（不要 Markdown 代码块之外的多余文字）：",
  '{"summary":"一句话总体诊断","risks":[{"title":"简短标题","severity":"error|warn|info","designators":["R1"],"explanation":"为什么危险/现象","suggestion":"具体检查或修改建议"}]}',
  "若没有发现硬规则之外的新风险，risks 返回空数组并在 summary 中说明。",
].join("\n");

/** 深度语义审图。未配置 AI 或调用失败时返回 ok:false（由调用方降级）。 */
export async function semanticReview(input: {
  ir: ProjectIR;
  run: RuleRunSummary;
  bom: BomAudit;
  question?: string;
}): Promise<AiResult<AiSemanticReview>> {
  const config = resolveAiConfig();
  if (!config) return { ok: false, error: "未配置 AI_API_KEY，跳过 AI 语义审图（使用本地确定性兜底）" };
  const brief = buildProjectBrief(input.ir, input.run, input.bom);
  const truncated = brief.length > 60_000;
  const omittedChars = truncated ? brief.length - 60_000 : 0;
  const userContent = [
    input.question ? `用户关注的问题：${input.question}` : "用户没有指定问题，请全面审阅。",
    "工程简报（JSON）：",
    truncated
      ? `${brief.slice(0, 60_000)}\n...（简报已截断：省略 ${String(omittedChars)} 字符；meta.truncated=true，未展示的网络/引脚条数见 meta.omittedNetPinCount）`
      : brief,
  ].join("\n\n");
  const messages: ChatMessage[] = [
    { role: "system", content: SEMANTIC_SYSTEM_PROMPT },
    { role: "user", content: userContent },
  ];
  try {
    const result = await chatCompletion(messages, { timeoutMs: 120_000 }, config);
    const parsed = extractJsonObject<{ summary?: unknown; risks?: unknown }>(result.content);
    const risks: AiRisk[] = [];
    const notes: string[] = [];
    const ignoredDesignators: string[] = [];
    const knownDesignators = new Set(input.ir.components.map((c) => c.designator));
    if (truncated) notes.push(`工程简报超过 60,000 字符，已截断（省略 ${String(omittedChars)} 字符），AI 未能看到完整工程。`);
    if (parsed && Array.isArray(parsed.risks)) {
      for (const raw of parsed.risks as unknown[]) {
        if (!raw || typeof raw !== "object") continue;
        const r = raw as Record<string, unknown>;
        const severity = r["severity"] === "error" || r["severity"] === "info" ? r["severity"] : "warn";
        const title = String(r["title"] ?? "AI 风险");
        const explanation = String(r["explanation"] ?? "");
        const suggestion = String(r["suggestion"] ?? "");
        const rawDesignators = r["designators"];
        const formatOk =
          Array.isArray(rawDesignators) &&
          rawDesignators.length > 0 &&
          rawDesignators.every((d) => typeof d === "string" && /^[A-Za-z]+[0-9]+$/.test(d.trim()));
        if (!formatOk) {
          // 位号为空/格式错误：降级为文本结论，不进入风险表
          notes.push(`AI 风险「${title}」缺少合法位号，已降级为文本：${explanation}${suggestion ? `（建议：${suggestion}）` : ""}`);
          continue;
        }
        const allDesignators = (rawDesignators as string[]).map((d) => d.trim());
        const valid = allDesignators.filter((d) => knownDesignators.has(d));
        const unknown = allDesignators.filter((d) => !knownDesignators.has(d));
        if (unknown.length > 0) {
          ignoredDesignators.push(...unknown);
        }
        if (valid.length === 0) {
          notes.push(`AI 风险「${title}」关联的位号均不在当前工程中，已降级为文本：${explanation}`);
          continue;
        }
        risks.push({ title, severity, designators: [...new Set(valid)], explanation, suggestion });
      }
    }
    const ignored = [...new Set(ignoredDesignators)];
    if (ignored.length > 0) notes.push(`AI 报告了未知位号 ${ignored.join("、")}，已忽略`);
    const summary = parsed && typeof parsed.summary === "string" ? parsed.summary : result.content.trim().slice(0, 2000);
    const base = {
      model: config.model,
      summary,
      risks,
      ...(truncated ? { truncated: true, omittedChars } : {}),
      ...(ignored.length > 0 ? { ignoredDesignators: ignored } : {}),
      ...(notes.length > 0 ? { notes } : {}),
    };
    if (parsed) return { ok: true, ...base };
    return { ok: true, ...base, parseError: "AI 返回未能解析为 JSON，已保留原文摘要" };
  } catch (error) {
    return { ok: false, error: error instanceof AiError ? error.message : errorText(error) };
  }
}

const VISION_SYSTEM_PROMPT = [
  "你是一名硬件工程师，正在复核由自动化 ECO 修改后的原理图截图。",
  "检查版面可读性：新增器件是否压住文字/其他器件、网络标签与器件值标注是否清晰、连接线是否穿过文字或器件、接口/连接器方向是否合理、整体是否干净可读。",
  "只根据图片和给定上下文判断；看不到或不确定就说明不确定性，不要编造。",
  '输出 JSON：{"summary":"总体可读性结论","issues":[{"severity":"error|warn|info","description":"具体问题","location":"大致位置，如左下/右下/坐标附近"}]}',
].join("\n");

/** 多模态视觉复核：把 PNG 以 data URL 传给模型；不支持图片时优雅降级。 */
export async function visionReview(input: {
  images: Array<{ path: string; label: string }>;
  focus?: string;
}): Promise<AiResult<AiVisionReview>> {
  const config = resolveAiConfig();
  if (!config) return { ok: false, error: "未配置 AI_API_KEY，跳过视觉复核（使用本地确定性兜底）" };
  const images = input.images.filter((item) => {
    try {
      readFileSync(item.path);
      return true;
    } catch {
      return false;
    }
  });
  if (images.length === 0) return { ok: false, error: "没有可读取的截图文件" };
  const parts: ContentPart[] = [];
  const notes: string[] = [];
  for (const image of images) {
    const data = readFileSync(image.path);
    const mime = image.path.toLowerCase().endsWith(".jpg") || image.path.toLowerCase().endsWith(".jpeg") ? "image/jpeg" : "image/png";
    parts.push({ type: "text", text: `图片：${image.label}（${image.path}）` });
    parts.push({ type: "image_url", image_url: { url: `data:${mime};base64,${data.toString("base64")}` } });
    notes.push(image.path);
  }
  if (input.focus) parts.push({ type: "text", text: `重点检查：${input.focus}` });
  const messages: ChatMessage[] = [
    { role: "system", content: VISION_SYSTEM_PROMPT },
    { role: "user", content: parts },
  ];
  try {
    const result = await chatCompletion(messages, { timeoutMs: 180_000 }, config);
    const parsed = extractJsonObject<{ summary?: unknown; issues?: unknown }>(result.content);
    const issues: AiVisionIssue[] = [];
    if (parsed && Array.isArray(parsed.issues)) {
      for (const raw of parsed.issues as unknown[]) {
        if (!raw || typeof raw !== "object") continue;
        const r = raw as Record<string, unknown>;
        const severity = r["severity"] === "error" || r["severity"] === "info" ? r["severity"] : "warn";
        issues.push({
          severity,
          description: String(r["description"] ?? ""),
          location: String(r["location"] ?? ""),
        });
      }
    }
    const summary = parsed && typeof parsed.summary === "string" ? parsed.summary : result.content.trim().slice(0, 2000);
    return { ok: true, model: config.model, summary, issues, images: notes, degraded: false };
  } catch (error) {
    return { ok: false, error: `视觉复核失败（模型可能不支持多模态）：${errorText(error)}` };
  }
}

export interface ToolLoopStep {
  tool: string;
  arguments: string;
  result: string;
}

export interface ToolLoopResult {
  steps: ToolLoopStep[];
  finalText: string;
  model: string;
}

/**
 * 自然语言 Tool Calling 循环：模型决定调用哪些工具，executor 负责真正执行并返回文本结果。
 * 未配置 AI 时返回 ok:false，由调用方走确定性兜底。
 */
export async function runToolLoop(input: {
  question: string;
  systemPrompt: string;
  tools: ToolDefinition[];
  executor: (name: string, argsJson: string) => Promise<string>;
  messages?: ChatMessage[];
  maxRounds?: number;
}): Promise<AiResult<ToolLoopResult>> {
  const config = resolveAiConfig();
  if (!config) return { ok: false, error: "未配置 AI_API_KEY，跳过工具调用闭环（使用本地确定性兜底）" };
  const messages: ChatMessage[] = input.messages ?? [
    { role: "system", content: input.systemPrompt },
    { role: "user", content: input.question },
  ];
  if (!input.messages) {
    messages[0] = { role: "system", content: input.systemPrompt };
  }
  const steps: ToolLoopStep[] = [];
  const maxRounds = input.maxRounds ?? 8;
  try {
    for (let round = 0; round < maxRounds; round += 1) {
      const result = await chatCompletion(messages, { tools: input.tools, timeoutMs: 120_000 }, config);
      if (result.toolCalls.length === 0) {
        return { ok: true, steps, finalText: result.content.trim(), model: config.model };
      }
      messages.push({ role: "assistant", content: result.content || null, tool_calls: result.toolCalls });
      for (const call of result.toolCalls) {
        let output: string;
        try {
          output = await input.executor(call.function.name, call.function.arguments);
        } catch (error) {
          output = JSON.stringify({ error: errorText(error) });
        }
        steps.push({ tool: call.function.name, arguments: call.function.arguments, result: output });
        messages.push({ role: "tool", tool_call_id: call.id, name: call.function.name, content: output });
      }
    }
    return { ok: false, error: `工具调用超过 ${String(maxRounds)} 轮仍未结束` };
  } catch (error) {
    return { ok: false, error: error instanceof AiError ? error.message : errorText(error) };
  }
}

/** 把 OpenAI tool_calls 转成可读文本，便于写日志/报告。 */
export function describeToolCalls(calls: ToolCall[]): string[] {
  return calls.map((c) => `${c.function.name}(${c.function.arguments})`);
}
