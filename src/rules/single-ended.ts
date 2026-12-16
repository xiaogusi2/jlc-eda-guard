/**
 * 规则 4：单端/悬空网络 + 阻容缺值。
 * - 只连了 1 个引脚的网络：多半是改版漏连或网络标签拼写错误
 * - 电阻/电容/电感没有参数值：BOM 无法采购、无法校验
 */
import type { Finding, Rule } from "./types.js";
import { finding } from "./types.js";
import { isSupplyNet } from "./util.js";

export const singleEndedNetRule: Rule = {
  id: "SINGLE_ENDED_NET",
  name: "单端网络/缺值",
  description: "孤立网络与缺参数的阻容感",
  run(ir) {
    const findings: Finding[] = [];

    for (const net of ir.nets) {
      if (net.connections.length !== 1) continue;
      if (isSupplyNet(net.name)) continue; // 电源/地网络天然可能只有一个引脚，不报
      const pin = net.connections[0];
      if (!pin) continue;
      findings.push(
        finding("SINGLE_ENDED_NET", "warn", `网络 ${net.name} 只连接了 ${pin.ref}`, `该网络只有 1 个引脚（${pin.ref}，引脚名 ${pin.pinName || "?"}），疑似漏连、断线或标签拼写错误`, {
          nets: [net.name],
          pins: [pin.ref],
          designators: [pin.designator],
        }, { pinName: pin.pinName }),
      );
    }

    for (const component of ir.components) {
      if (component.kind !== "resistor" && component.kind !== "capacitor" && component.kind !== "inductor") continue;
      if (component.value.trim() !== "") continue;
      findings.push(
        finding("SINGLE_ENDED_NET", "warn", `${component.designator} 缺少参数值`, `${component.designator}（${component.name || component.device}）没有填写阻容值，BOM 与设计校验都会失效`, {
          designators: [component.designator],
        }, { kind: component.kind, footprint: component.footprint }),
      );
    }

    return findings;
  },
};
