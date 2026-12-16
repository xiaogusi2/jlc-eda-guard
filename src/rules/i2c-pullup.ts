/**
 * 规则 2：I2C 上拉。
 * 识别 SDA/SCL 类网络，检查是否存在一端接该网络、另一端接电源的电阻。
 */
import type { Finding, Rule } from "./types.js";
import { finding } from "./types.js";
import { componentOf, i2cRole, isPowerNet, parseResistance } from "./util.js";

export const i2cPullUpRule: Rule = {
  id: "I2C_PULLUP",
  name: "I2C 上拉",
  description: "SDA/SCL 网络必须有上拉电阻接到电源网络",
  run(ir) {
    const findings: Finding[] = [];

    for (const net of ir.nets) {
      const role = i2cRole(net.name);
      if (!role) continue;
      if (net.connections.length < 2) continue; // 单端网络交给规则 4

      const resistorPins = net.connections.filter((p) => componentOf(ir, p.designator)?.kind === "resistor");
      const resistors = [...new Set(resistorPins.map((p) => p.designator))];

      if (resistors.length === 0) {
        findings.push(
          finding("I2C_PULLUP", "error", `${role} 网络无上拉`, `网络 ${net.name} 上没有任何电阻，I2C 总线缺少上拉`, {
            nets: [net.name],
            designators: [...new Set(net.connections.map((p) => p.designator))],
          }, { role }),
        );
        continue;
      }

      const pulled: string[] = [];
      for (const designator of resistors) {
        const component = componentOf(ir, designator);
        const otherNet = otherEndNet(ir, designator, net.name);
        const ohm = parseResistance(component?.value ?? "");
        if (otherNet !== null && isPowerNet(otherNet)) {
          pulled.push(designator);
          if (ohm !== null && (ohm < 1_000 || ohm > 100_000)) {
            findings.push(
              finding("I2C_PULLUP", "warn", `${role} 上拉阻值可疑`, `${designator} 阻值 "${component?.value ?? ""}" 不在常见 I2C 上拉区间 1k–100k`, {
                nets: [net.name],
                designators: [designator],
              }, { role, ohm }),
            );
          }
        } else {
          findings.push(
            finding("I2C_PULLUP", "error", `${role} 上拉未接电源`, `${designator} 连接到 ${net.name}，但另一端接 ${otherNet ?? "未知网络"} 而非电源`, {
              nets: [net.name, ...(otherNet ? [otherNet] : [])],
              designators: [designator],
            }, { role, otherNet }),
          );
        }
      }

      if (pulled.length === 0) {
        findings.push(
          finding("I2C_PULLUP", "error", `${role} 网络无有效上拉`, `网络 ${net.name} 上的 ${resistors.join("/")} 均未接到电源`, {
            nets: [net.name],
            designators: resistors,
          }, { role }),
        );
      }
    }

    return findings;
  },
};

function otherEndNet(ir: Parameters<Rule["run"]>[0], designator: string, netName: string): string | null {
  for (const net of ir.nets) {
    if (net.name === netName) continue;
    if (net.connections.some((p) => p.designator === designator)) return net.name;
  }
  return null;
}
