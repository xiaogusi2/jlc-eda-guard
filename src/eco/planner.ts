/** 由 IR + BOM 审计 + 规则结果推导出 ECO 修改清单（Diff）。 */
import type { ProjectIR } from "../eprj3/types.js";
import type { BomAudit, BomItem } from "../bom/audit.js";
import type { Finding } from "../rules/types.js";
import type { RuleRunSummary } from "../rules/index.js";
import { isPowerNet, parseResistance } from "../rules/util.js";
import { loadDictionary } from "../bom/dictionary.js";
import type { EcoPatch, EcoPlan } from "./types.js";

/** 新增电阻时顺带写入字典里的 0402 基础库编号与描述（匹配阻值）。 */
function basicResistorFor(value: string): { lcsc: string; description: string } | null {
  try {
    const target = parseResistance(value);
    if (target === null) return null;
    const dict = loadDictionary();
    const hit = dict.parts.find((part) => {
      if (part.kind !== "resistor" || part.package !== "0402") return false;
      const ohm = parseResistance(part.value);
      return ohm !== null && Math.abs(ohm - target) <= target * 0.02;
    });
    return hit ? { lcsc: hit.lcsc, description: hit.description } : null;
  } catch {
    return null;
  }
}

export interface EcoPlanOptions {
  projectPath: string;
  /** 是否包含「补器件」类补丁（需要编辑器真实几何，执行较慢） */
  includeCircuitRepair?: boolean;
}

export function buildEcoPlan(
  ir: ProjectIR,
  audit: BomAudit,
  run: RuleRunSummary,
  options: EcoPlanOptions,
): EcoPlan {
  const patches: EcoPatch[] = [];
  const seen = new Set<string>();
  const add = (patch: EcoPatch): void => {
    const key = `${patch.kind}|${patch.target}|${JSON.stringify(patch.params)}`;
    if (seen.has(key)) return;
    seen.add(key);
    patches.push(patch);
  };

  // 1) 缺参数值 → 写入推断值（仅电阻/电容）
  for (const item of audit.items) {
    if (!item.included || !item.issues.includes("MISSING_VALUE")) continue;
    const value = proposeValue(ir, item);
    add({
      id: `value-${item.designator}`,
      kind: "set-value",
      target: item.designator,
      title: `补全 ${item.designator} 参数值`,
      detail: `${item.designator}（${item.name}，${item.footprint}）当前值为空 → 写入 "${value}"`,
      fixExpectation: "SINGLE_ENDED「缺少参数值」与官方 ATTRMATCHCODE 相关内容减少",
      params: { designator: item.designator, Value: value, Name: value },
    });
  }

  // 2) 缺立创编号 / 扩展库 → 写入基础库编号
  for (const item of audit.items) {
    if (!item.included || !item.recommendation) continue;
    const rec = item.recommendation;
    if (item.supplierPart === rec.lcsc) continue;
    add({
      id: `lcsc-${item.designator}`,
      kind: "set-lcsc",
      target: item.designator,
      title: `写入 ${item.designator} 立创编号`,
      detail: `${item.designator}（${item.name} ${item.value}）${item.supplierPart ? `原编号 ${item.supplierPart}（${item.lcscClass}）` : "缺立创编号"} → ${rec.lcsc}（${rec.description}，${rec.reason}）`,
      fixExpectation: "官方 ATTRMATCHCODE「器件无匹配的立创编号」告警减少；BOM 换料费下降",
      params: {
        designator: item.designator,
        "Supplier Part": rec.lcsc,
        "LCSC Part Name": rec.description,
        "JLCPCB Part Class": "Basic Part",
      },
    });
  }

  // 3) 电路补全：CC 下拉 / I2C 上拉
  if (options.includeCircuitRepair !== false) {
    const powerNet = pickPowerNet(ir);
    for (const finding of run.findings) {
      if (finding.severity !== "error") continue;
      if (finding.ruleId === "CC_PULLDOWN") {
        const connector = finding.refs.designators[0];
        const channel = String(finding.evidence.channel ?? "");
        if (!connector || (channel !== "CC1" && channel !== "CC2")) continue;
        const existingNet = finding.refs.nets[0];
        const basic = basicResistorFor("5.1k");
        add({
          id: `cc-${connector}-${channel}`,
          kind: "add-cc-pulldown",
          target: `${connector}.${channel}`,
          title: `给 ${connector} ${channel} 补 5.1kΩ 下拉`,
          detail: `${connector} 的 ${channel}（${existingNet ?? "未连接"}）缺少独立下拉 → 新增 5.1kΩ 电阻到 GND`,
          fixExpectation: "CC_PULLDOWN 错误消失",
          params: {
            connector,
            pinName: channel,
            value: "5.1k",
            flagType: "Ground",
            powerNet: "GND",
            net: existingNet ?? channel,
            deviceName: "0402",
            lcsc: basic?.lcsc ?? "",
            lcscName: basic?.description ?? "",
            anchorX: -40,
            anchorY: -30,
          },
        });
        continue;
      }
      if (finding.ruleId === "I2C_PULLUP" && (finding.title.includes("无上拉") || finding.title.includes("无有效上拉"))) {
        const netName = finding.refs.nets[0];
        if (!netName) continue;
        const net = ir.nets.find((n) => n.name === netName);
        const anchor = net?.connections[0];
        if (!anchor) continue;
        const basic = basicResistorFor("4.7k");
        add({
          id: `i2c-${netName}`,
          kind: "add-i2c-pullup",
          target: netName,
          title: `给 ${netName} 补 4.7kΩ 上拉到 ${powerNet ?? "VCC"}`,
          detail: `网络 ${netName} 无上拉 → 从 ${anchor.designator}.${anchor.pinName} 引出 4.7kΩ 到 ${powerNet ?? "VCC"}`,
          fixExpectation: "I2C_PULLUP 错误消失",
          params: {
            connector: anchor.designator,
            pinName: anchor.pinName,
            value: "4.7k",
            flagType: "Power",
            powerNet: powerNet ?? "VCC",
            net: netName,
            deviceName: "0402",
            lcsc: basic?.lcsc ?? "",
            lcscName: basic?.description ?? "",
            anchorX: -40,
            anchorY: -30,
          },
        });
      }
    }
  }

  const byKind: Record<string, number> = {};
  for (const patch of patches) byKind[patch.kind] = (byKind[patch.kind] ?? 0) + 1;

  return {
    schemaVersion: 1,
    projectPath: options.projectPath,
    createdAt: new Date().toISOString(),
    patches,
    summary: { total: patches.length, byKind },
  };
}

/** 给缺值器件推断一个合理默认值，并在 detail 里说明推断依据。 */
export function proposeValue(ir: ProjectIR, item: BomItem): string {
  if (item.kind === "capacitor") return "100nF";
  if (item.kind !== "resistor") return "";

  const nets = ir.nets.filter((net) =>
    net.connections.some((p) => p.designator === item.designator),
  );
  const power = nets.find((n) => isPowerNet(n.name));
  const signal = nets.find((n) => !isPowerNet(n.name));
  const signalName = signal?.name ?? "";

  if (/SDA|SCL|I2C/i.test(signalName)) return "4.7k";
  if (/CC1|CC2/i.test(signalName)) return "5.1k";
  if (power && signal) {
    // 电源到信号：优先按 LED 限流 1k，其次通用 10k
    const other = signal.connections.find((p) => p.designator !== item.designator);
    if (other && /^LED/i.test(other.designator)) return "1k";
    return "10k";
  }
  const existing = parseResistance(item.value);
  return existing === null ? "10k" : "";
}

/** 找一个「真实存在且连接数最多」的电源网络，用作上拉目标。 */
export function pickPowerNet(ir: ProjectIR): string | null {
  const candidates = ir.nets
    .filter((net) => isPowerNet(net.name) && !/GND/i.test(net.name))
    .sort((a, b) => b.connections.length - a.connections.length);
  return candidates[0]?.name ?? null;
}
