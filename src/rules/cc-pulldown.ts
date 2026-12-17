/**
 * 规则 1：USB Type-C CC 下拉。
 *
 * 真实拓扑判断：
 *  - 只有「一端在 CC 网络、另一端在 GND 网络」的电阻才算下拉；
 *  - 另一端在其他网络（串联 0Ω / ESD / 电阻跨接 CC1-CC2）不再报 error，最多 info；
 *  - CC1 与 CC2 只要网络同名就报「短接」error（与是否有下拉无关）；
 *  - 电阻两端网络从 IR 的引脚网络映射直接推导；无法确定（多端器件 / 两端同网别名）时跳过并记录 evidence。
 */
import type { Finding, Rule } from "./types.js";
import { finding } from "./types.js";
import { componentNets, componentOf, isGroundNet, parseResistance } from "./util.js";

const TARGET_OHM = 5_100;
const TOLERANCE = 0.15; // 5.1k ±15% 覆盖 4.7k / 5.1k / 5.6k 的常见选型

interface Candidate {
  resistor: string;
  otherNet: string | null;
  ohm: number | null;
  status: "grounded" | "series" | "unknown";
}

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
      const cc1Net = cc.cc1;
      const cc2Net = cc.cc2;
      const shorted = Boolean(cc1Net && cc2Net && cc1Net === cc2Net);
      if (shorted && cc1Net) {
        findings.push(
          finding(
            "CC_PULLDOWN",
            "error",
            `${connector} CC1/CC2 短接`,
            `CC1 与 CC2 连接在同一个网络 ${cc1Net} 上，Type-C 必须使用两颗独立 5.1kΩ 电阻分别下拉`,
            { designators: [connector], nets: [cc1Net], pins: [] },
            { connector, channel: "CC1/CC2", net: cc1Net, candidates: [], reason: "cc1_cc2_same_net" },
            "CC_SHORT",
          ),
        );
      }

      const validByChannel = new Map<"CC1" | "CC2", string[]>();

      for (const channel of ["CC1", "CC2"] as const) {
        const netName = channel === "CC1" ? cc1Net : cc2Net;
        if (!netName) {
          findings.push(
            finding(
              "CC_PULLDOWN",
              "error",
              `${connector} ${channel} 未连接`,
              `${connector} 的 ${channel} 引脚没有连接任何网络`,
              { designators: [connector], nets: [], pins: [] },
              { connector, channel, net: null, candidates: [] },
              "CC_PIN_UNCONNECTED",
            ),
          );
          continue;
        }

        const net = ir.nets.find((n) => n.name === netName);
        const resistorDesignators = [
          ...new Set(
            (net?.connections ?? [])
              .filter((p) => componentOf(ir, p.designator)?.kind === "resistor")
              .map((p) => p.designator),
          ),
        ];

        const candidates: Candidate[] = [];
        const validCandidates: string[] = [];
        for (const designator of resistorDesignators) {
          const component = componentOf(ir, designator);
          const nets = componentNets(ir, designator);
          const others = nets.filter((n) => n !== netName);
          // 电阻必须是两端器件，且另外恰好有一个不同网络；否则无法确定拓扑
          let status: Candidate["status"] = "unknown";
          let otherNet: string | null = null;
          if (nets.length === 2 && others.length === 1 && others[0]) {
            otherNet = others[0];
            status = isGroundNet(otherNet) ? "grounded" : "series";
          }
          const ohm = parseResistance(component?.value ?? "") ?? parseResistance(component?.name ?? "");
          candidates.push({ resistor: designator, otherNet, ohm, status });
          if (status === "grounded") {
            const inRange = ohm !== null && Math.abs(ohm - TARGET_OHM) <= TARGET_OHM * TOLERANCE;
            if (inRange) validCandidates.push(designator);
            else {
              findings.push(
                finding(
                  "CC_PULLDOWN",
                  "warn",
                  `${connector} ${channel} 下拉阻值异常`,
                  `${designator} 阻值为 "${component?.value ?? ""}"，期望约 5.1kΩ`,
                  { designators: [connector, designator], nets: [netName], pins: [] },
                  { connector, channel, net: netName, candidates, ohm: ohm ?? null, expectedOhm: TARGET_OHM },
                  "CC_PULLDOWN_VALUE",
                ),
              );
            }
          }
        }

        validByChannel.set(channel, validCandidates);

        if (validCandidates.length === 0) {
          if (resistorDesignators.length === 0) {
            findings.push(
              finding(
                "CC_PULLDOWN",
                "error",
                `${connector} ${channel} 缺下拉电阻`,
                `网络 ${netName} 上没有电阻，${channel} 缺少 5.1kΩ 下拉到地`,
                { designators: [connector], nets: [netName], pins: [] },
                { connector, channel, net: netName, candidates: [] },
                "CC_MISSING_PULLDOWN",
              ),
            );
          } else if (candidates.some((c) => c.status === "series")) {
            // 另一端在其他网络（串联元件等）：不报 error，只给 info，避免误报
            findings.push(
              finding(
                "CC_PULLDOWN",
                "info",
                `${connector} ${channel} 下拉拓扑待确认`,
                `网络 ${netName} 上的 ${candidates.map((c) => c.resistor).join("/")} 另一端不在 GND（属于串联/其他网络），未发现可靠的下拉拓扑`,
                { designators: [connector, ...candidates.map((c) => c.resistor)], nets: [netName], pins: [] },
                { connector, channel, net: netName, candidates },
                "CC_PULLDOWN_SERIES",
              ),
            );
          } else if (!candidates.some((c) => c.status === "grounded")) {
            // 多端器件/网络别名等无法确定：跳过并记录 evidence
            findings.push(
              finding(
                "CC_PULLDOWN",
                "info",
                `${connector} ${channel} 无法确定下拉拓扑`,
                `网络 ${netName} 上的电阻 ${candidates.map((c) => c.resistor).join("/")} 两端网络无法确定（多端器件或网络别名），已跳过判定`,
                { designators: [connector, ...candidates.map((c) => c.resistor)], nets: [netName], pins: [] },
                { connector, channel, net: netName, candidates },
                "CC_PULLDOWN_UNKNOWN",
              ),
            );
          }
        }
      }

      const cc1Valid = validByChannel.get("CC1") ?? [];
      const cc2Valid = validByChannel.get("CC2") ?? [];
      const shared = cc1Valid.find((r) => cc2Valid.includes(r));
      if (shared) {
        findings.push(
          finding(
            "CC_PULLDOWN",
            "error",
            `${connector} CC1/CC2 短接共用下拉电阻`,
            `CC1 与 CC2 都通过 ${shared} 下拉，Type-C 必须使用两颗独立 5.1kΩ 电阻`,
            { designators: [connector, shared], nets: [cc1Net ?? "", cc2Net ?? ""].filter(Boolean), pins: [] },
            { connector, sharedResistor: shared, candidates: [shared] },
            "CC_SHARED_PULLDOWN",
          ),
        );
      }
    }

    return findings;
  },
};
