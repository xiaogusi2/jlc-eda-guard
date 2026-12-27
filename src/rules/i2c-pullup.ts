/**
 * 规则 2：I2C 上拉。
 *
 * 只有「一端在 SDA/SCL 网络、另一端在电源网络」的电阻才算有效上拉；
 * 串联电阻只有在其另一端网络确实能经电阻上拉到电源时才算有效；
 * 没有任何有效上拉（含只挂了串联/终端电阻）报 error I2C_MISSING_PULLUP（带 code/evidence），
 * 上拉接地报 I2C_PULLUP_TO_GROUND error；无法确定拓扑时给 info。
 */
import type { Finding, Rule } from "./types.js";
import { finding } from "./types.js";
import { componentNets, componentOf, i2cRole, isGroundNet, isPowerNet, parseResistance } from "./util.js";

interface Candidate {
  resistor: string;
  otherNet: string | null;
  ohm: number | null;
  status: "pullup" | "grounded" | "other" | "unknown";
}

const SCREEN_BUS_PATTERN = /(^|[_\-.])(LCD|OLED|TFT|DISP|DISPLAY|SPI)(?=$|[_\-.\d])/i;
const SCREEN_HINT = "疑似屏幕/外接模块接口，请确认是 SPI 还是由模块侧上拉";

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

      const resistorDesignators = [
        ...new Set(
          net.connections
            .filter((p) => componentOf(ir, p.designator)?.kind === "resistor")
            .map((p) => p.designator),
        ),
      ];
      const designatorsOnNet = [...new Set(net.connections.map((p) => p.designator))];

      const screenBus = SCREEN_BUS_PATTERN.test(net.name);
      if (resistorDesignators.length === 0) {
        findings.push(
          finding(
            "I2C_PULLUP",
            screenBus ? "warn" : "error",
            `${role} 网络无上拉`,
            `网络 ${net.name} 上没有任何电阻，I2C 总线缺少上拉${screenBus ? `；${SCREEN_HINT}` : ""}`,
            { nets: [net.name], designators: designatorsOnNet, pins: [] },
            { role, signal: role, net: net.name, candidates: [], ...(screenBus ? { screenBus: true } : {}) },
            "I2C_MISSING_PULLUP",
          ),
        );
        continue;
      }

      const candidates: Candidate[] = [];
      let effective = 0;
      for (const designator of resistorDesignators) {
        const component = componentOf(ir, designator);
        const nets = componentNets(ir, designator);
        const others = nets.filter((n) => n !== net.name);
        let status: Candidate["status"] = "unknown";
        let otherNet: string | null = null;
        if (nets.length === 2 && others.length === 1 && others[0]) {
          otherNet = others[0];
          status = isPowerNet(otherNet) ? "pullup" : isGroundNet(otherNet) ? "grounded" : "other";
        }
        const ohm = parseResistance(component?.value ?? "");
        candidates.push({ resistor: designator, otherNet, ohm, status });
        if (status === "pullup") {
          effective += 1;
          if (ohm !== null && (ohm < 1_000 || ohm > 100_000)) {
            findings.push(
              finding(
                "I2C_PULLUP",
                "warn",
                `${role} 上拉阻值可疑`,
                `${designator} 阻值 "${component?.value ?? ""}" 不在常见 I2C 上拉区间 1k–100k`,
                { nets: [net.name], designators: [designator], pins: [] },
                { role, signal: role, net: net.name, candidates, ohm },
                "I2C_PULLUP_VALUE",
              ),
            );
          }
        } else if (status === "grounded") {
          findings.push(
            finding(
              "I2C_PULLUP",
              "error",
              `${role} 上拉接到了地`,
              `${designator} 连接到 ${net.name}，另一端接 ${otherNet ?? "GND"}（地），I2C 上拉应接电源而非地`,
              { nets: [net.name, ...(otherNet ? [otherNet] : [])], designators: [designator], pins: [] },
              { role, signal: role, net: net.name, candidates, otherNet },
              "I2C_PULLUP_TO_GROUND",
            ),
          );
        }
      }

      if (effective === 0) {
        const hasSeries = candidates.some((c) => c.status === "other");
        const hasGrounded = candidates.some((c) => c.status === "grounded");
        // 串联电阻另一端网络若通过另一颗电阻上拉到电源，则视为有效上拉（串联限流/隔离电阻场景）
        const seriesToPower = candidates.some((c) => {
          if (c.status !== "other" || !c.otherNet) return false;
          const farNet = ir.nets.find((n) => n.name === c.otherNet);
          return (farNet?.connections ?? []).some((pin) => {
            if (pin.designator === c.resistor) return false;
            if (componentOf(ir, pin.designator)?.kind !== "resistor") return false;
            return componentNets(ir, pin.designator).some((n) => n !== c.otherNet && isPowerNet(n));
          });
        });
        if (hasGrounded) {
          // 已有「上拉接地」错误，不再重复报「无有效上拉」
        } else if (seriesToPower) {
          // 经串联电阻另一端上拉到电源：有效上拉，不报错
        } else if (hasSeries && !seriesToPower) {
          findings.push(
            finding(
              "I2C_PULLUP",
              screenBus ? "warn" : "error",
              `${role} 网络无有效上拉`,
              `网络 ${net.name} 只有串联/其他网络连接的电阻（${candidates.map((c) => `${c.resistor}→${c.otherNet ?? "未知"}`).join("、")}），未发现接到电源的上拉${screenBus ? `；${SCREEN_HINT}` : ""}`,
              { nets: [net.name], designators: resistorDesignators, pins: [] },
              { role, signal: role, net: net.name, candidates, ...(screenBus ? { screenBus: true } : {}) },
              "I2C_MISSING_PULLUP",
            ),
          );
        } else if (candidates.every((c) => c.status === "unknown")) {
          findings.push(
            finding(
              "I2C_PULLUP",
              "info",
              `${role} 上拉拓扑无法确定`,
              `网络 ${net.name} 上的电阻 ${resistorDesignators.join("/")} 两端网络无法确定（多端器件或网络别名），已跳过判定`,
              { nets: [net.name], designators: resistorDesignators, pins: [] },
              { role, signal: role, net: net.name, candidates },
              "I2C_PULLUP_UNKNOWN",
            ),
          );
        } else {
          findings.push(
            finding(
              "I2C_PULLUP",
              screenBus ? "warn" : "error",
              `${role} 网络无有效上拉`,
              `网络 ${net.name} 上的 ${resistorDesignators.join("/")} 均未接到电源${screenBus ? `；${SCREEN_HINT}` : ""}`,
              { nets: [net.name], designators: resistorDesignators, pins: [] },
              { role, signal: role, net: net.name, candidates, ...(screenBus ? { screenBus: true } : {}) },
              "I2C_MISSING_PULLUP",
            ),
          );
        }
      }
    }

    return findings;
  },
};
