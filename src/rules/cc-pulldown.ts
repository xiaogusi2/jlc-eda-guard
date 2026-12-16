/**
 * 规则 1：USB Type-C CC 下拉。
 * CC1/CC2 必须各自经约 5.1kΩ 电阻独立下拉到地；共用一颗电阻或缺失下拉都要报错。
 */
import type { Finding, Rule } from "./types.js";
import { finding } from "./types.js";
import { componentOf, isGroundNet, parseResistance } from "./util.js";

const TARGET_OHM = 5_100;
const TOLERANCE = 0.15; // 5.1k ±15% 覆盖 4.7k / 5.1k / 5.6k 的常见选型

export const ccPullDownRule: Rule = {
  id: "CC_PULLDOWN",
  name: "Type-C CC 下拉",
  description: "检测 Type-C 连接器 CC1/CC2 是否各自独立通过约 5.1kΩ 下拉到地",
  run(ir) {
    const findings: Finding[] = [];

    // 谁拥有 CC1/CC2 引脚（引脚名来自网表）
    const ccOwners = new Map<string, { cc1?: string; cc2?: string }>();
    for (const net of ir.nets) {
      for (const pin of net.connections) {
        const upper = pin.pinName.trim().toUpperCase();
        if (upper !== "CC1" && upper !== "CC2") continue;
        const entry = ccOwners.get(pin.designator) ?? {};
        if (upper === "CC1") entry.cc1 = net.name;
        else entry.cc2 = net.name;
        ccOwners.set(pin.designator, entry);
      }
    }

    for (const [connector, cc] of ccOwners) {
      const channelResults: Array<{ channel: "CC1" | "CC2"; net: string | undefined; resistor: string | undefined }> = [];

      for (const channel of ["CC1", "CC2"] as const) {
        const netName = channel === "CC1" ? cc.cc1 : cc.cc2;
        if (!netName) {
          findings.push(
            finding("CC_PULLDOWN", "error", `${connector} ${channel} 未连接`, `${connector} 的 ${channel} 引脚没有连接任何网络`, {
              designators: [connector],
            }, { channel }),
          );
          channelResults.push({ channel, net: undefined, resistor: undefined });
          continue;
        }

        const net = ir.nets.find((n) => n.name === netName);
        const resistorPins = (net?.connections ?? []).filter((p) => componentOf(ir, p.designator)?.kind === "resistor");
        const resistorDesignators = [...new Set(resistorPins.map((p) => p.designator))];

        if (resistorDesignators.length === 0) {
          findings.push(
            finding("CC_PULLDOWN", "error", `${connector} ${channel} 缺下拉电阻`, `网络 ${netName} 上没有电阻，${channel} 缺少 5.1kΩ 下拉到地`, {
              designators: [connector],
              nets: [netName],
            }, { channel }),
          );
          channelResults.push({ channel, net: netName, resistor: undefined });
          continue;
        }

        // 逐颗电阻检查：另一端是否落地、阻值是否接近 5.1k
        const validCandidates: string[] = [];
        for (const designator of resistorDesignators) {
          const component = componentOf(ir, designator);
          const otherNet = otherEndNet(ir, designator, netName);
          const ohm = parseResistance(component?.value ?? "") ?? parseResistance(component?.name ?? "");
          const grounded = otherNet !== null && isGroundNet(otherNet);
          const inRange = ohm !== null && Math.abs(ohm - TARGET_OHM) <= TARGET_OHM * TOLERANCE;

          if (!grounded) {
            findings.push(
              finding("CC_PULLDOWN", "error", `${connector} ${channel} 下拉未接地`, `${designator} 连接 ${netName} 的一端，另一端接 ${otherNet ?? "未知网络"}，未接地`, {
                designators: [connector, designator],
                nets: [netName, ...(otherNet ? [otherNet] : [])],
              }, { channel, ohm: ohm ?? null }),
            );
          } else if (!inRange) {
            findings.push(
              finding("CC_PULLDOWN", "warn", `${connector} ${channel} 下拉阻值异常`, `${designator} 阻值为 "${component?.value ?? ""}"，期望约 5.1kΩ`, {
                designators: [connector, designator],
                nets: [netName],
              }, { channel, ohm: ohm ?? null, expectedOhm: TARGET_OHM }),
            );
          } else {
            validCandidates.push(designator);
          }
        }

        channelResults.push({ channel, net: netName, resistor: validCandidates[0] });
      }

      const [cc1, cc2] = channelResults;
      if (cc1?.resistor && cc2?.resistor && cc1.resistor === cc2.resistor) {
        findings.push(
          finding("CC_PULLDOWN", "error", `${connector} CC1/CC2 短接共用下拉电阻`, `CC1 与 CC2 都通过 ${cc1.resistor} 下拉，Type-C 必须使用两颗独立 5.1kΩ 电阻`, {
            designators: [connector, cc1.resistor],
            nets: [cc1.net ?? "", cc2.net ?? ""].filter(Boolean),
          }, { sharedResistor: cc1.resistor }),
        );
      } else if (cc1?.resistor && cc2?.resistor && cc1.net === cc2.net) {
        findings.push(
          finding("CC_PULLDOWN", "error", `${connector} CC1/CC2 短接`, `CC1 与 CC2 都连接在同一个网络 ${cc1.net} 上`, {
            designators: [connector],
            nets: [cc1.net ?? ""].filter(Boolean),
          }, {}),
        );
      }
    }

    return findings;
  },
};

/** 找出某器件与指定网络相连的引脚之外的那个引脚所在的网络 */
function otherEndNet(ir: Parameters<Rule["run"]>[0], designator: string, netName: string): string | null {
  const nets: string[] = [];
  for (const net of ir.nets) {
    if (net.connections.some((p) => p.designator === designator)) nets.push(net.name);
  }
  const others = nets.filter((n) => n !== netName);
  return others.length > 0 ? (others[0] ?? null) : null;
}
