/**
 * 规则 5：PCB 去耦电容距离。
 * 对每个 IC 的每个电源焊盘，计算同一电源网络下最近电容焊盘的物理距离（mm），
 * 超过阈值（默认 8mm）给出带坐标与距离的警告；完全没有电容则报缺失。
 * 同一 IC 在同一电源网络上的多个电源脚合并为一条警告（列出最远距离与涉及引脚），
 * 避免大型芯片在报告里刷出十几条重复问题。
 */
import type { Finding, Rule } from "./types.js";
import { finding } from "./types.js";
import { componentOf, isPowerNet } from "./util.js";

export interface DecouplingOptions {
  thresholdMm: number;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;
const round3 = (value: number): number => Math.round(value * 1000) / 1000;

export const decouplingRule: Rule = {
  id: "DECOUPLING_DISTANCE",
  name: "去耦电容距离",
  description: "IC 电源焊盘到同网络最近去耦电容焊盘的距离（按芯片 + 电源网络聚合）",
  run(ir) {
    const findings: Finding[] = [];
    const threshold = 8;

    const caps = ir.pcb.components.filter((c) => componentOf(ir, c.designator)?.kind === "capacitor");
    if (caps.length === 0) return findings;

    for (const ic of ir.pcb.components) {
      const component = componentOf(ir, ic.designator);
      if (!component || component.kind !== "ic") continue;

      interface PadDistance {
        pin: string;
        pad: { x: number; y: number };
        distance: number;
        cap: string;
        capPad: { x: number; y: number };
      }
      const byNet = new Map<string, { missing: PadDistance[]; far: PadDistance[] }>();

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

        const group = byNet.get(net) ?? { missing: [], far: [] };
        byNet.set(net, group);
        const pin = `${ic.designator}.${pad.padNumber}`;
        const icPad = { x: round3(pad.x), y: round3(pad.y) };
        if (!best) {
          group.missing.push({ pin, pad: icPad, distance: Number.POSITIVE_INFINITY, cap: "", capPad: icPad });
        } else if (best.distance > threshold) {
          group.far.push({
            pin,
            pad: icPad,
            distance: best.distance,
            cap: best.cap,
            capPad: { x: round3(best.pad.x), y: round3(best.pad.y) },
          });
        }
      }

      for (const [net, group] of byNet) {
        if (group.missing.length > 0) {
          const pins = group.missing.map((p) => p.pin);
          findings.push(
            finding(
              "DECOUPLING_DISTANCE",
              "warn",
              `${ic.designator} 的 ${net} 无去耦电容（${pins.length} 个电源脚）`,
              `${ic.designator} 在 ${net} 网络上的 ${pins.length} 个电源脚（${pins.join("、")}）附近没有任何电容落在同一网络`,
              { designators: [ic.designator], nets: [net], pins },
              {
                net,
                thresholdMm: threshold,
                padCount: pins.length,
                pins,
                pads: group.missing.map((p) => ({ pin: p.pin, icPad: p.pad })),
                icPosition: { x: ic.x, y: ic.y },
              },
            ),
          );
        }

        if (group.far.length > 0) {
          const pads = [...group.far].sort((a, b) => a.distance - b.distance);
          const max = pads.reduce((worst, p) => (p.distance > worst.distance ? p : worst), pads[0]!);
          const pins = pads.map((p) => p.pin);
          const nearestCaps = [...new Set(pads.map((p) => p.cap))];
          const maxText = round2(max.distance).toFixed(2);
          findings.push(
            finding(
              "DECOUPLING_DISTANCE",
              "warn",
              `${ic.designator} 的 ${net} 去耦电容过远（${pads.length} 个电源脚）`,
              `${ic.designator} 有 ${pads.length} 个 ${net} 电源脚距最近电容 ${nearestCaps.join("、")} 超 ${String(threshold)} mm，最远 ${maxText} mm`,
              { designators: [ic.designator, ...nearestCaps], nets: [net], pins },
              {
                net,
                distanceMm: round3(max.distance),
                maxDistanceMm: round3(max.distance),
                thresholdMm: threshold,
                padCount: pads.length,
                pins,
                pads: pads.map((p) => ({
                  pin: p.pin,
                  distanceMm: round3(p.distance),
                  icPad: p.pad,
                  cap: p.cap,
                  capPad: p.capPad,
                })),
                icPosition: { x: ic.x, y: ic.y },
              },
            ),
          );
        }
      }
    }

    return findings;
  },
};
