/**
 * 规则 3：UART 同向相连疑点。
 * 同一个非电源/地网络上出现两个及以上同向命名引脚（TX 连 TX、RX 连 RX），
 * 典型原因是发/收没交叉。
 */
import type { Finding, Rule } from "./types.js";
import { finding } from "./types.js";
import { isSupplyNet, uartDirection } from "./util.js";

export const uartCrossoverRule: Rule = {
  id: "UART_CROSSOVER",
  name: "UART 交叉疑点",
  description: "同一信号网络上不应出现多个同向 TX/RX 引脚",
  run(ir) {
    const findings: Finding[] = [];

    for (const net of ir.nets) {
      if (isSupplyNet(net.name)) continue;
      if (net.connections.length < 2) continue;

      const tx = net.connections.filter((p) => uartDirection(p.pinName) === "TX");
      const rx = net.connections.filter((p) => uartDirection(p.pinName) === "RX");

      for (const [direction, pins] of [
        ["TX", tx],
        ["RX", rx],
      ] as const) {
        if (pins.length < 2) continue;
        const refs = pins.map((p) => p.ref);
        findings.push(
          finding(
            "UART_CROSSOVER",
            "error",
            `网络 ${net.name} 上出现 ${String(pins.length)} 个 ${direction} 引脚`,
            `${refs.join(" / ")} 都是 ${direction} 方向，UART 应 TX→RX 交叉连接。若确为总线并联（如多接收端）可忽略。`,
            { nets: [net.name], pins: refs, designators: [...new Set(pins.map((p) => p.designator))] },
            { direction, pinCount: pins.length, pinNames: pins.map((p) => p.pinName) },
          ),
        );
      }
    }

    return findings;
  },
};
