/**
 * 确定性排障助手（不调用大模型）：
 *   用户中文问题描述 + 工程体检结果 → 根因 / 影响范围 / 修复建议 / 哪些可被 ECO 自动修复。
 * 全部结论都来自已算出的 Finding / BOM 审计 / ECO 方案，不做猜测。
 */
import type { Finding, Severity } from "../rules/types.js";
import { formatRefs } from "../rules/util.js";
import type { RuleRunSummary } from "../rules/index.js";
import type { BomAudit } from "../bom/audit.js";
import type { EcoPatch, EcoPlan } from "../eco/types.js";

export interface AgentInput {
  projectPath: string;
  run: RuleRunSummary;
  bom: BomAudit;
  plan: EcoPlan | null;
  /** 用户中文问题描述；为空表示要全面解读 */
  question?: string;
}

export interface AgentCause {
  title: string;
  severity: Severity | "bom";
  detail: string;
  refs: string[];
  /** 能自动修复的 ECO 补丁标题（空 = 需人工） */
  autoFix: string[];
  manualAdvice: string;
}

export interface AgentConsultation {
  schemaVersion: 1;
  mode: "deterministic-no-llm";
  question: string;
  summary: string;
  causes: AgentCause[];
  affected: { designators: string[]; nets: string[] };
  planCoverage: { autoFixableFindings: number; totalFindings: number; manualFindings: number; proposedPatches: number };
  suggestedCommands: string[];
  note: string;
}

/** 中文/英文关键词 → 相关规则或问题域 */
const TOPIC_KEYWORDS: Array<{ topic: string; pattern: RegExp }> = [
  { topic: "cc", pattern: /type-?c|typec|usb|cc\d?|受电|下拉|5\.1k|5k1/i },
  { topic: "i2c", pattern: /i2c|i²c|sda|scl|上拉|pull-?up/i },
  { topic: "uart", pattern: /uart|串口|txd?|rxd?|交叉|crossover|同向/i },
  { topic: "single", pattern: /单端|悬空|孤立|漏连|拼写|缺值|缺参数|属性|没有值|value/i },
  { topic: "decoupling", pattern: /去耦|退耦|距离|电容|decap|离.*太远|太远/i },
  { topic: "drc", pattern: /drc|pcb|焊盘|坐标|网络表|网表|netlist|官方/i },
  { topic: "bom", pattern: /bom|立创|lcsc|换料|降本|平替|基础库|扩展库|编号|成本|省钱|价格/i },
  { topic: "errors", pattern: /错误|报错|error|不通过|失败|红线|严重|根因|为什么/i },
  { topic: "warn", pattern: /警告|warn|提示|隐患/i },
];

const RULE_TOPICS: Record<string, string> = {
  CC_PULLDOWN: "cc",
  I2C_PULLUP: "i2c",
  UART_CROSSOVER: "uart",
  SINGLE_ENDED: "single",
  DECOUPLING: "decoupling",
  NATIVE_DRC: "drc",
};

/**
 * 判断一个 ECO 补丁是否真的在修复某条 finding。
 * 只做「补丁类型 + 目标对象」的精确对齐，避免把同一器件/同一条网络上的其它补丁误挂过来
 * （例：I2C_SDA 无上拉的 finding 引用了 J1，但 J1.CC2 的 add-cc-pulldown 与它无关）。
 */
function patchFixesFinding(patch: EcoPatch, finding: Finding): boolean {
  const params = patch.params as Record<string, unknown>;
  switch (finding.ruleId) {
    case "CC_PULLDOWN": {
      if (patch.kind !== "add-cc-pulldown") return false;
      const connector = finding.refs.designators[0] ?? "";
      const channel = String(finding.evidence.channel ?? "");
      return params.connector === connector && String(params.pinName ?? "") === channel;
    }
    case "I2C_PULLUP": {
      if (patch.kind !== "add-i2c-pullup") return false;
      const netName = finding.refs.nets[0] ?? "";
      return patch.target === netName && String(params.net ?? "") === netName;
    }
    case "SINGLE_ENDED_NET": {
      if (finding.title.includes("缺少参数值")) {
        return patch.kind === "set-value" && finding.refs.designators.includes(patch.target);
      }
      // 孤立网络：只有明确给该网络补器件/补接线的补丁才算修复它
      if (patch.kind === "add-cc-pulldown" || patch.kind === "add-i2c-pullup") {
        return typeof params.net === "string" && finding.refs.nets.includes(params.net);
      }
      return false;
    }
    case "NATIVE_DRC": {
      const tag = [finding.evidence.rule, finding.evidence.rawType, finding.evidence.errorType]
        .map((v) => String(v ?? ""))
        .join(" ");
      if (patch.kind === "set-lcsc") {
        return /ATTRMATCHCODE/i.test(tag) && finding.refs.designators.includes(patch.target);
      }
      return false;
    }
    default:
      return false;
  }
}

function patchMatchesFinding(plan: EcoPlan | null, finding: Finding): string[] {
  if (!plan) return [];
  return plan.patches
    .filter((patch) => patchFixesFinding(patch, finding))
    .map((patch) => `${patch.kind}：${patch.title}`);
}

function manualAdviceFor(finding: Finding): string {
  switch (finding.ruleId) {
    case "UART_CROSSOVER":
      return "人工确认两根同名信号（TX 对 TX / RX 对 RX）是否交错错接，交换其中一侧网络或改网络标签后复检。";
    case "NATIVE_DRC":
      return nativeDrcAdvice(finding);
    case "SINGLE_ENDED":
      return "补全悬空端的连线，或删除孤立网络标签并修正拼写；缺参数值请回到器件属性补齐。";
    case "DECOUPLING":
      return "把去耦电容移到 IC 电源引脚附近（建议 < 8mm 且尽量贴焊盘），或补加同电源网络的去耦电容。";
    default:
      return "人工复核该问题后决定是否改板。";
  }
}

/** 官方 DRC 按其规则/错误类型给出对应排障建议（不再全部套同一句模板）。 */
function nativeDrcAdvice(finding: Finding): string {
  const ev = finding.evidence;
  const tag = [ev.rule, ev.rawType, ev.errorType, ev.ruleName].map((v) => String(v ?? "")).join(" ");
  if (/ATTRMATCHCODE/i.test(tag)) {
    return "为器件补全/更正「立创编号（Supplier Part）」：改用立创基础库料号或在属性中填写有效的 C 编号（本项目可生成 set-lcsc 补丁自动写入）。";
  }
  if (/CHECKFLOATPIN/i.test(tag)) {
    return "该引脚悬空未连线：若是设计需要的 NC，请添加“非连接（No Connect）”标记；若是漏连，请补齐导线/网络连接后复检。";
  }
  if (/SHOWDANDLING/i.test(tag)) {
    return "存在悬空导线或未闭合网络：检查导线端点是否真正落在引脚连接点上，删除多余导线，或补上网络标签/连接。";
  }
  if (/FLAGTONET/i.test(tag)) {
    return "网络标识（VCC/GND 等）未连接到任何网络：把网络符号放到导线上，或删除多余的网络标识。";
  }
  if (/netlist/i.test(tag)) {
    return "原理图与 PCB 网络表不一致：在嘉立创 EDA 中执行「设计 → 更新/转换原理图到 PCB」同步网络，再核对封装引脚映射（Pin Map）。";
  }
  return "按官方 DRC 报文中的位号/焊盘/坐标定位，修正后重新运行官方 DRC。";
}

function bomCauses(bom: BomAudit, plan: EcoPlan | null): AgentCause[] {
  const causes: AgentCause[] = [];
  for (const item of bom.items) {
    if (!item.included || item.issues.length === 0) continue;
    const rec = item.recommendation;
    const parts: string[] = [];
    if (item.issues.includes("MISSING_LCSC")) parts.push("缺少立创编号");
    if (item.issues.includes("MISSING_VALUE")) parts.push("缺少参数值");
    if (item.issues.includes("EXTENDED_PART")) parts.push(`使用扩展库物料${item.supplierPart ? ` ${item.supplierPart}` : ""}`);
    if (item.issues.includes("UNKNOWN_CLASS")) parts.push("库类型未知");
    const autoFix = patchMatchesBom(plan, item.designator);
    const manualAdvice = item.issues.includes("MISSING_VALUE")
      ? "补充阻容值后才能生成准确的 BOM 与降本建议。"
      : rec
        ? "确认平替料号的封装、电气规格与库存后写入 BOM。"
        : "在数据字典中补充对应基础库料号。";
    causes.push({
      title: `BOM：${item.designator}（${item.name || item.kind}）`,
      severity: "bom",
      detail: `${item.designator} ${parts.join("、")}${item.value ? `，当前值 ${item.value}` : ""}。${
        rec
          ? `兼容基础库平替：${rec.lcsc}（${rec.description}），换料后预计每颗省 1 次换料费。`
          : "字典内暂无同封装/同规格兼容基础库平替，需人工选型。"
      }`,
      refs: [item.designator],
      autoFix,
      // 已纳入 ECO 自动修复的条目不再输出「请人工…」这类矛盾提示
      manualAdvice: autoFix.length > 0 ? "" : manualAdvice,
    });
  }
  return causes;
}

function patchMatchesBom(plan: EcoPlan | null, designator: string): string[] {
  if (!plan) return [];
  return plan.patches.filter((p) => p.target === designator).map((p) => `${p.kind}：${p.title}`);
}

/** 主入口：返回结构化排障结论。 */
export function analyzeProject(input: AgentInput): AgentConsultation {
  const question = (input.question ?? "").trim();
  const topics = TOPIC_KEYWORDS.filter((t) => t.pattern.test(question)).map((t) => t.topic);
  const wantAll = topics.length === 0;

  const ruleCauses: AgentCause[] = [];
  for (const finding of input.run.findings) {
    const topic = RULE_TOPICS[finding.ruleId] ?? "other";
    if (!wantAll) {
      const relevant =
        topics.includes(topic) ||
        (topics.includes("errors") && finding.severity === "error") ||
        (topics.includes("warn") && finding.severity === "warn");
      if (!relevant) continue;
    }
    const autoFix = patchMatchesFinding(input.plan, finding);
    ruleCauses.push({
      title: `[${finding.severity}] ${finding.title}`,
      severity: finding.severity,
      detail: finding.message,
      refs: formatRefs(finding) ? formatRefs(finding).split(/[、,]\s*/) : [],
      autoFix,
      // 已纳入 ECO 自动修复的问题，不再显示「需人工改板」的建议，避免自相矛盾
      manualAdvice: autoFix.length > 0 ? "" : manualAdviceFor(finding),
    });
  }
  const bomCauseList =
    wantAll || topics.includes("bom") || topics.includes("errors") || topics.includes("warn")
      ? bomCauses(input.bom, input.plan)
      : [];
  const allCauses: AgentCause[] = [...ruleCauses, ...bomCauseList];

  const allFindings = input.run.findings;
  const autoFixable = allFindings.filter((f) => patchMatchesFinding(input.plan, f).length > 0).length;

  const counts = input.run.counts;
  const bomTotals = input.bom.totals;
  const lines: string[] = [];
  const verdictText = counts.error > 0 ? "不通过" : counts.warn > 0 ? "有警告" : "通过";
  lines.push(
    `体检结论：${verdictText}（错误 ${String(counts.error)} / 警告 ${String(counts.warn)} / 提示 ${String(counts.info)}）。` +
      `当前 ${String(allFindings.length)} 条规则问题中，${String(autoFixable)} 条可由 ECO 自动修复，${String(allFindings.length - autoFixable)} 条需人工确认。`,
  );
  if (bomTotals.uniquePartCount > 0) {
    lines.push(
      `BOM：${String(bomTotals.componentCount)} 颗参与器件、${String(bomTotals.uniquePartCount)} 个唯一料号；` +
        `缺立创编号 ${String(bomTotals.missingLcsc)}、缺参数值 ${String(bomTotals.missingValue)}、扩展/未知库 ${String(bomTotals.extendedOrUnknown)}；` +
        `按现有字典与估算口径，单次下单预计可省 SMT 换料费 ¥${bomTotals.estimatedChangeoverSaving.toFixed(2)}。`,
    );
  }
  if (allCauses.length === 0) {
    lines.push(question ? `针对问题「${question}」没有匹配到相关问题，可去掉关键词或以空问题查看全面解读。` : "未发现任何问题。");
  } else if (!wantAll) {
    lines.push(
      `与问题「${question}」相关规则问题 ${String(ruleCauses.length)} 条，BOM 单件建议 ${String(bomCauseList.length)} 条，见下方列表。`,
    );
  }
  if (input.plan && input.plan.patches.length > 0) {
    lines.push(`已生成 ${String(input.plan.patches.length)} 个 ECO 自动修复补丁（先 --dry-run 预览，确认后 --apply 执行并自动备份）。`);
  }

  const designators = new Set<string>();
  const nets = new Set<string>();
  for (const f of allFindings) {
    for (const d of f.refs.designators) designators.add(d);
    for (const n of f.refs.nets) nets.add(n);
  }

  const q = "'";
  const commands = [
    `npm run inspect -- --project ${q}${input.projectPath}${q}`,
    `npm run eco -- --project ${q}${input.projectPath}${q} --dry-run`,
    `npm run eco -- --project ${q}${input.projectPath}${q} --apply`,
    `npm run copilot -- --project ${q}${input.projectPath}${q}${question ? ` --desc ${q}${question}${q}` : ""} --apply`,
  ];

  return {
    schemaVersion: 1,
    mode: "deterministic-no-llm",
    question,
    summary: lines.join("\n"),
    causes: allCauses,
    affected: { designators: [...designators].sort(), nets: [...nets].sort() },
    planCoverage: {
      autoFixableFindings: autoFixable,
      totalFindings: allFindings.length,
      manualFindings: allFindings.length - autoFixable,
      proposedPatches: input.plan?.patches.length ?? 0,
    },
    suggestedCommands: commands,
    note: "本结论由确定性规则引擎、BOM 审计与 ECO 规划器直接生成，未调用大模型；所有数字均来自本次提取的 ProjectIR。",
  };
}
