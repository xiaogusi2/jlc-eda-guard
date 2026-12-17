/** 由 IR + BOM 审计 + 规则结果推导出 ECO 修改清单（Diff）。 */
import type { ProjectIR } from "../eprj3/types.js";
import type { BomAudit, BomItem } from "../bom/audit.js";
import type { Finding } from "../rules/types.js";
import type { RuleRunSummary } from "../rules/index.js";
import { componentNets, isPowerNet, parseResistance } from "../rules/util.js";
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
  /** 缺参数值时是否自动写入推断值；默认 false，只在报告里给出建议值 */
  autoValues?: boolean;
}

export function buildEcoPlan(
  ir: ProjectIR,
  audit: BomAudit,
  run: RuleRunSummary,
  options: EcoPlanOptions,
): EcoPlan {
  const patches: EcoPatch[] = [];
  const suggestions: NonNullable<EcoPlan["suggestions"]> = [];
  const notes: string[] = [];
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
    if (!value) continue;
    if (options.autoValues === true) {
      add({
        id: `value-${item.designator}`,
        kind: "set-value",
        target: item.designator,
        title: `补全 ${item.designator} 参数值`,
        detail: `${item.designator}（${item.name}，${item.footprint}）当前值为空 → 写入推断值 "${value}"（--auto-values 已开启）`,
        fixExpectation: "SINGLE_ENDED「缺少参数值」与官方 ATTRMATCHCODE 相关内容减少",
        params: { designator: item.designator, Value: value, Name: value },
        confidence: 0.6,
      });
    } else {
      suggestions.push({
        designator: item.designator,
        value,
        reason: `依据所在网络与器件类型推断的建议值（并非自动写入；确需自动写入请加 --auto-values）`,
      });
      notes.push(`${item.designator} 缺少参数值：建议值 "${value}" 仅写入报告，未自动生成 set-value（如需自动写入请加 --auto-values）`);
    }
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
    // 跨页分配新电阻位号：基于 IR 全量 R 位号取最大号 + 1，再逐补丁递增
    let maxR = 0;
    for (const component of ir.components) {
      const match = /^R(\d+)$/.exec(component.designator);
      if (match?.[1]) maxR = Math.max(maxR, Number.parseInt(match[1], 10));
    }
    for (const finding of run.findings) {
      if (finding.severity !== "error") continue;
      if (finding.ruleId === "CC_PULLDOWN" && (finding.code === undefined || finding.code === "CC_MISSING_PULLDOWN" || finding.code === "CC_PIN_UNCONNECTED")) {
        const connector = finding.refs.designators[0];
        const channel = String(finding.evidence.channel ?? "");
        if (!connector || (channel !== "CC1" && channel !== "CC2")) continue;
        const existingNet = finding.refs.nets[0];
        const basic = basicResistorFor("5.1k");
        maxR += 1;
        add({
          id: `cc-${connector}-${channel}`,
          kind: "add-cc-pulldown",
          target: `${connector}.${channel}`,
          title: `给 ${connector} ${channel} 补 5.1kΩ 下拉`,
          detail: `${connector} 的 ${channel}（${existingNet ?? "未连接"}）缺少独立下拉 → 新增 5.1kΩ 电阻到 GND`,
          fixExpectation: "CC_PULLDOWN 错误消失",
          params: {
            designator: `R${String(maxR)}`,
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
      if (finding.ruleId === "I2C_PULLUP" && finding.code === "I2C_MISSING_PULLUP") {
        const netName = finding.refs.nets[0];
        if (!netName) continue;
        const net = ir.nets.find((n) => n.name === netName);
        const anchor = net?.connections[0];
        if (!anchor) continue;
        const powerNet = pickPowerNet(ir, netName, anchor.designator);
        if (!powerNet) {
          notes.push(`网络 ${netName} 找不到局部电源网络（锚点器件与该信号连通子图内均无 VCC/VDD/VBUS），未生成上拉补丁`);
          continue;
        }
        const basic = basicResistorFor("4.7k");
        maxR += 1;
        add({
          id: `i2c-${netName}`,
          kind: "add-i2c-pullup",
          target: netName,
          title: `给 ${netName} 补 4.7kΩ 上拉到 ${powerNet}`,
          detail: `网络 ${netName} 无上拉 → 从 ${anchor.designator}.${anchor.pinName} 引出 4.7kΩ 到 ${powerNet}`,
          fixExpectation: "I2C_PULLUP 错误消失",
          params: {
            designator: `R${String(maxR)}`,
            connector: anchor.designator,
            pinName: anchor.pinName,
            value: "4.7k",
            flagType: "Power",
            powerNet,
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
    ...(suggestions.length > 0 ? { suggestions } : {}),
    ...(notes.length > 0 ? { notes } : {}),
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

/**
 * 局部电源网络选择（不再全局兜底 "VCC"）：
 *  1) 优先锚点器件自身的 VCC/VDD/VBUS 等电源引脚所在网络；
 *  2) 否则在信号网所在连通子图内查找器件连接的电源网络；
 *  3) 都取不到返回 null（调用方不生成补丁，并把原因写入报告 notes）。
 */
export function pickPowerNet(ir: ProjectIR, netName: string, anchorDesignator?: string): string | null {
  const isSupply = (name: string): boolean => isPowerNet(name) && !/GND/i.test(name);
  const sorted = (names: Iterable<string>): string | null => {
    const unique = [...new Set(names)].filter(isSupply);
    const scored = unique
      .map((name) => ({ name, count: ir.nets.find((n) => n.name === name)?.connections.length ?? 0 }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "en"));
    return scored[0]?.name ?? null;
  };

  const anchor = anchorDesignator ?? ir.nets.find((n) => n.name === netName)?.connections[0]?.designator;
  if (anchor) {
    const anchorNet = sorted(componentNets(ir, anchor).filter((n) => n !== netName));
    if (anchorNet) return anchorNet;
  }

  // 信号网所在连通子图（跨器件-网络双向 BFS）
  const designators = new Set<string>();
  const visitedNets = new Set<string>([netName]);
  const queueNets: string[] = [netName];
  while (queueNets.length > 0) {
    const current = queueNets.shift() as string;
    const net = ir.nets.find((n) => n.name === current);
    for (const pin of net?.connections ?? []) {
      if (designators.has(pin.designator)) continue;
      designators.add(pin.designator);
      for (const otherNet of componentNets(ir, pin.designator)) {
        if (visitedNets.has(otherNet)) continue;
        visitedNets.add(otherNet);
        queueNets.push(otherNet);
      }
    }
  }
  const supplyNames: string[] = [];
  for (const designator of designators) {
    for (const name of componentNets(ir, designator)) {
      if (isSupply(name) && !visitedNets.has(name)) supplyNames.push(name);
    }
  }
  // 连通子图遍历已包含电源网（visitedNets），这里直接收集所有电源网
  const allSupply = [...visitedNets].filter(isSupply);
  return sorted([...supplyNames, ...allSupply]);
}
