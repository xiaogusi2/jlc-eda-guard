/**
 * 安全修改护栏（不可动项）。
 *
 * 这里只放纯函数，供 apply / CLI / MCP / 报告 / 单元测试共用：
 *  - 文档与报告里展示的护栏清单与执行时代码检查共用同一份定义，避免“纸面护栏”；
 *  - 任何校验失败都发生在创建快照与打开编辑会话之前（拒绝执行，不产生副作用）。
 */
import type { ProjectIR } from "../eprj3/types.js";
import type { EcoPatch, EcoPlan } from "../eco/types.js";

export interface Guardrail {
  id: string;
  title: string;
  detail: string;
}

export const SAFETY_GUARDRAILS: readonly Guardrail[] = [
  {
    id: "snapshot-before-write",
    title: "修改前整目录快照",
    detail:
      "每次 --apply 前把 .eprj3 所在独立目录复制到 data/backups/ 并导出改前 PNG；公共目录（盘符根/主目录/桌面/文档）直接拒绝，多 .eprj3 / >2000 文件 / >500MB 需 --force-backup，排除 .git、node_modules、data、tmp、dist，并只保留最近 20 份快照。",
  },
  {
    id: "copy-only",
    title: "样本工程只读",
    detail: "仓库内 _test/demo 等样本工程保持只读；注入故障、执行修复只在副本上进行，回滚只需用备份目录覆盖。",
  },
  {
    id: "pcb-consistency",
    title: "PCB 不一致不强行同步",
    detail: "修复前官方 PCB DRC 存在 Netlist Error / Import Changes 时，拒绝自动 importChanges，只在报告里标注“待手动更新 PCB”。",
  },
  {
    id: "session-ownership",
    title: "不触碰用户会话",
    detail: "只关闭本进程 open 出来的 session（sessionId 登记校验）；origin:user 会话一律拒绝操作。",
  },
  {
    id: "verified-ids",
    title: "仅操作已校验对象",
    detail: "补丁类型走白名单、参数在 apply 前校验，目标位号/网络必须存在于当前 ProjectIR；校验失败发生在快照与任何写入之前，未知补丁类型直接拒绝。",
  },
];

const ALLOWED_KINDS = new Set(["set-value", "set-lcsc", "add-cc-pulldown", "add-i2c-pullup"]);
/** set-value / set-lcsc 允许写入的原理图属性键（外加兼容参数键与设计器元数据） */
const ALLOWED_PATCH_PROPERTY_KEYS = new Set([
  "designator",
  "reason",
  "Value",
  "value",
  "Name",
  "Supplier Part",
  "lcsc",
  "LCSC Part Name",
  "JLCPCB Part Class",
]);
const LCSC_PATTERN = /^C\d+$/;
const GROUND_HINT = /GND|VSS|0V|EARTH|CHASSIS/i;
const POWER_HINT = /VCC|VDD|VBUS|VBAT|VIN|VOUT|3V3|5V|12V|V\+/i;

export interface PlanSafetyResult {
  ok: boolean;
  errors: string[];
}

function paramText(patch: EcoPatch, key: string): string {
  const raw = patch.params?.[key];
  return raw === undefined || raw === null ? "" : String(raw).trim();
}

/** 取第一个非空参数（兼容新旧字段名，例如 Value / value、Supplier Part / lcsc）。 */
function firstParam(patch: EcoPatch, keys: string[]): string {
  for (const key of keys) {
    const value = paramText(patch, key);
    if (value !== "") return value;
  }
  return "";
}

function patchErrors(patch: EcoPatch, ir?: ProjectIR): string[] {
  const errors: string[] = [];
  const id = patch.id || "(无 id)";
  if (!id || id === "(无 id)") errors.push("补丁缺少 id");
  if (!ALLOWED_KINDS.has(patch.kind)) errors.push(`补丁 ${id} 类型 ${String(patch.kind)} 不在白名单`);
  if (!patch.target || patch.target.trim() === "") errors.push(`补丁 ${id} 缺少 target`);

  const comps = ir ? new Set(ir.components.map((c) => c.designator)) : null;
  const netSet = ir ? new Set(ir.nets.map((n) => n.name)) : null;

  switch (patch.kind) {
    case "set-value":
      // planner 产物：params = { designator, Value, Name }（整表属性写入）；也兼容简写 value。
      if (!firstParam(patch, ["Value", "value"])) errors.push(`补丁 ${id} 缺少 params.Value（兼容 params.value）`);
      if (comps && !comps.has(patch.target)) errors.push(`补丁 ${id} 目标器件 ${patch.target} 不在 ProjectIR 中`);
      for (const key of Object.keys(patch.params ?? {})) {
        if (!ALLOWED_PATCH_PROPERTY_KEYS.has(key)) errors.push(`补丁 ${id} 不允许写入属性键 ${key}（不在白名单）`);
      }
      break;
    case "set-lcsc":
      // planner 产物：params = { designator, "Supplier Part", "LCSC Part Name", "JLCPCB Part Class" }；也兼容简写 lcsc。
      if (!LCSC_PATTERN.test(firstParam(patch, ["Supplier Part", "lcsc"]))) {
        errors.push(`补丁 ${id} 的立创编号（params["Supplier Part"] / params.lcsc）不是合法的立创编号（C+数字）`);
      }
      if (comps && !comps.has(patch.target)) errors.push(`补丁 ${id} 目标器件 ${patch.target} 不在 ProjectIR 中`);
      for (const key of Object.keys(patch.params ?? {})) {
        if (!ALLOWED_PATCH_PROPERTY_KEYS.has(key)) errors.push(`补丁 ${id} 不允许写入属性键 ${key}（不在白名单）`);
      }
      break;
    case "add-cc-pulldown": {
      const net = paramText(patch, "net");
      const powerNet = paramText(patch, "powerNet");
      const connector = paramText(patch, "connector") || patch.target.split(".")[0] || "";
      const channel = /\.CC[12]$/.test(patch.target) ? patch.target.slice(-3) : "";
      const pinName = paramText(patch, "pinName");
      const lcsc = paramText(patch, "lcsc");
      if (!/\.CC[12]$/.test(patch.target)) errors.push(`补丁 ${id} 目标必须是 <连接器>.CC1/CC2`);
      if (pinName && channel && pinName.toUpperCase() !== channel) {
        errors.push(`补丁 ${id} 的 pinName（${pinName}）与目标 ${patch.target} 不一致`);
      }
      if (!net) errors.push(`补丁 ${id} 缺少 params.net`);
      if (!powerNet || !GROUND_HINT.test(powerNet)) errors.push(`补丁 ${id} 的 powerNet 必须为地网络（GND/VSS）`);
      if (netSet && powerNet && !netSet.has(powerNet)) {
        errors.push(`补丁 ${id} 的 powerNet ${powerNet} 不存在于 ProjectIR 网络列表`);
      }
      if (lcsc !== "" && !LCSC_PATTERN.test(lcsc)) errors.push(`补丁 ${id} 的 params.lcsc 不是合法的立创编号（C+数字）`);
      if (comps && !comps.has(connector)) errors.push(`补丁 ${id} 目标连接器 ${connector} 不在 ProjectIR 中`);
      if (netSet && net && !netSet.has(net) && !/^CC[12]$/.test(net)) errors.push(`补丁 ${id} 的网络 ${net} 不存在且不是新 CC 通道`);
      break;
    }
    case "add-i2c-pullup": {
      const net = paramText(patch, "net");
      const powerNet = paramText(patch, "powerNet");
      const connector = paramText(patch, "connector");
      const lcsc = paramText(patch, "lcsc");
      if (!net) errors.push(`补丁 ${id} 缺少 params.net`);
      if (!powerNet || !POWER_HINT.test(powerNet)) errors.push(`补丁 ${id} 的 powerNet 必须为电源网络`);
      if (netSet && powerNet && !netSet.has(powerNet)) {
        errors.push(`补丁 ${id} 的 powerNet ${powerNet} 不存在于 ProjectIR 网络列表`);
      }
      if (lcsc !== "" && !LCSC_PATTERN.test(lcsc)) errors.push(`补丁 ${id} 的 params.lcsc 不是合法的立创编号（C+数字）`);
      if (netSet && net && !netSet.has(net)) errors.push(`补丁 ${id} 的网络 ${net} 不在 ProjectIR 中`);
      if (comps && connector !== "" && !comps.has(connector)) errors.push(`补丁 ${id} 的锚点器件 ${connector} 不在 ProjectIR 中`);
      break;
    }
    default:
      break;
  }
  return errors;
}

/** 在快照/写入之前校验整份 ECO 计划；返回全部错误而不是抛异常，便于 CLI 展示。 */
export function validateEcoPlan(plan: EcoPlan, ir: ProjectIR): PlanSafetyResult {
  if (!ir || !Array.isArray(ir.components) || !Array.isArray(ir.nets)) {
    // 缺少 IR 属于调用方编程错误，直接抛出，避免“没拿到真实 IR 也能放行”的静默退化。
    throw new TypeError("validateEcoPlan 必须基于真实 ProjectIR：未提供 IR 或 IR 缺少 components/nets");
  }
  const errors: string[] = [];
  if (!plan || typeof plan.projectPath !== "string" || plan.projectPath.trim() === "") errors.push("计划缺少 projectPath");
  if (!Array.isArray(plan.patches)) {
    errors.push("计划缺少 patches 数组");
    return { ok: false, errors };
  }
  const seen = new Set<string>();
  for (const patch of plan.patches) {
    if (seen.has(patch.id)) errors.push(`补丁 id 重复：${patch.id}`);
    seen.add(patch.id);
    errors.push(...patchErrors(patch, ir));
  }
  return { ok: errors.length === 0, errors };
}

export function assertSafeEcoPlan(plan: EcoPlan, ir: ProjectIR): void {
  const result = validateEcoPlan(plan, ir);
  if (!result.ok) {
    throw new Error(`ECO 安全护栏拒绝执行：\n- ${result.errors.join("\n- ")}`);
  }
}

/** PCB 是否与原理图一致：存在 Netlist Error / Import Changes 即不一致，不能自动同步。 */
export function pcbSyncAllowed(ir: ProjectIR): boolean {
  return !ir.nativeDrc.pcb.some(
    (v) => /netlist/i.test(v.errorType ?? "") || /import changes/i.test(v.rule ?? ""),
  );
}

/** 编辑器内用户手工打开的会话（origin:user）在本工具里属于保护对象。 */
export function isProtectedSessionId(sessionId: string): boolean {
  return /^origin:user/i.test(sessionId.trim());
}

/** 只有本进程 open 出来、且不是受保护用户会话的 session 才允许 close。 */
export function isOwnedSessionId(sessionId: string, ownedSessionIds: ReadonlySet<string>): boolean {
  return !isProtectedSessionId(sessionId) && ownedSessionIds.has(sessionId);
}

export function assertOwnedSession(sessionId: string, ownedSessionIds: ReadonlySet<string>): void {
  if (!isOwnedSessionId(sessionId, ownedSessionIds)) {
    throw new Error(`拒绝操作非本进程创建的会话：${sessionId}`);
  }
}
