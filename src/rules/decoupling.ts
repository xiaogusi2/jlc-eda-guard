/**
 * 规则 5：PCB 去耦电容距离。
 * 对每个 IC 的每个电源焊盘，计算同一电源网络下最近电容焊盘的物理距离（mm），
 * 超过阈值（默认 8mm）给出带坐标与距离的警告；完全没有电容则报缺失。
 */
import type { Finding, Rule } from "./types.js";
import { finding } from "./types.js";
import { componentOf, isPowerNet } from "./util.js";

export interface DecouplingOptions {
  thresholdMm: number;
}

export const decouplingRule: Rule = {
  id: "DECOUPLING_DISTANCE",
  name: "去耦电容距离",
  description: "IC 电源焊盘到同网络最近去耦电容焊盘的距离",
  run(ir) {
    const findings: Finding[] = [];
    const threshold = 8;

    const caps = ir.pcb.components.filter((c) => componentOf(ir, c.designator)?.kind === "capacitor");
    if (caps.length === 0) return findings;

    for (const ic of ir.pcb.components) {
      const component = componentOf(ir, ic.designator);
      if (!component || component.kind !== "ic") continue;

      for (const pad of ic.pads) {
        const net = pad.net.trim();
        if (!net || !isPowerNet(net)) continue;

        let best: { cap: string; distance: number; pad: { x: number; y: number } } | null = null;
        for (const cap of caps) {
          for (const capPad of cap.pads) {
            if (capPad.net.trim() !== net) continue;
            const distance = Math.hypot(capPad.x - pad.x, capPad.y - pad.y);
            if (!best || distance < best.distance) {
              best = { cap: cap.designator, distance, pad: { x: capPad.x, y: capPad.y } };
            }
          }
        }

        if (!best) {
          findings.push(
            finding("DECOUPLING_DISTANCE", "warn", `${ic.designator}.${pad.padNumber} 电源网络 ${net} 无去耦电容`, `IC ${ic.designator} 的 ${net} 焊盘附近没有任何电容落在同一网络`, {
              designators: [ic.designator],
              nets: [net],
              pins: [`${ic.designator}.${pad.padNumber}`],
            }, { net, thresholdMm: threshold, icPosition: { x: ic.x, y: ic.y } }),
          );
          continue;
        }

        if (best.distance > threshold) {
          findings.push(
            finding(
              "DECOUPLING_DISTANCE",
              "warn",
              `${ic.designator}.${pad.padNumber} 去耦电容过远`,
              `网络 ${net} 上最近电容 ${best.cap} 距离 ${(Math.round(best.distance * 100) / 100).toFixed(2)} mm，超过阈值 ${String(threshold)} mm`,
              { designators: [ic.designator, best.cap], nets: [net], pins: [`${ic.designator}.${pad.padNumber}`] },
              {
                net,
                distanceMm: Math.round(best.distance * 1000) / 1000,
                thresholdMm: threshold,
                icPad: { x: Math.round(pad.x * 1000) / 1000, y: Math.round(pad.y * 1000) / 1000 },
                capPad: { x: Math.round(best.pad.x * 1000) / 1000, y: Math.round(best.pad.y * 1000) / 1000 },
              },
            ),
          );
        }
      }
    }

    return findings;
  },
};
