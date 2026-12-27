/** 规则共用的判定工具：电源/地网络识别、位号分类、阻值解析、引脚名归一化。 */
import type { ComponentIR, NetIR, ProjectIR } from "../eprj3/types.js";

const GROUND_PATTERN = /(^|[_\-])(A|D|P|S)?GND(\d+)?(_|$)/i;
const GROUND_EXACT = /^(AGND|DGND|PGND|GNDA|GNDD|VSS|VSSA|0V|EARTH|CHASSIS)$/i;
const VOLTAGE_CORE = "\\+?(?:\\d+(?:\\.\\d+)?V|\\d+V\\d+)";
const SUPPLY_TOKEN = "(?:VCC|VDD|VDDA|VDDB|AVCC|DVCC|AVDD|DVDD|VBUS|VBAT|VIN|VOUT|VREF|VSYS|V\\+)";
const RAIL_QUALIFIER = "(?:A|D|P|S|IO|CORE|MAIN|SYS|STBY|AUX|BAT|USB|PLL|ADC|ANA|DIG|REF|IN|OUT|EXT|INT|PWR|RTC|AON|DDR|CPU|PHY|PERIPH)";
const POWER_PATTERN = new RegExp(
  "^(?:" +
    `${VOLTAGE_CORE}(?:[_-]?${RAIL_QUALIFIER}\\d*)?` +
    `|${SUPPLY_TOKEN}\\d*(?:[_-]?${VOLTAGE_CORE})?(?:[_-]?${RAIL_QUALIFIER}\\d*)?` +
    `|[A-Za-z0-9]+[_-]${SUPPLY_TOKEN}\\d*(?:[_-]?${VOLTAGE_CORE})?(?:[_-]?${RAIL_QUALIFIER}\\d*)?` +
    `|[A-Za-z0-9]+[_-]${VOLTAGE_CORE}(?:[_-]?${RAIL_QUALIFIER}\\d*)?` +
  ")$",
  "i",
);

export function isGroundNet(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  if (GROUND_EXACT.test(trimmed)) return true;
  return GROUND_PATTERN.test(trimmed) || /GND$/i.test(trimmed);
}

export function isPowerNet(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  if (isGroundNet(trimmed)) return false;
  return POWER_PATTERN.test(trimmed);
}

export function isSupplyNet(name: string): boolean {
  return isPowerNet(name) || isGroundNet(name);
}

export function componentOf(ir: ProjectIR, designator: string): ComponentIR | undefined {
  return ir.components.find((c) => c.designator === designator);
}

export function netOf(ir: ProjectIR, name: string): NetIR | undefined {
  return ir.nets.find((n) => n.name === name);
}

/** 某器件通过引脚连接到的所有不同网络（用于判断电阻两端拓扑；无法确定时返回空/单元素）。 */
export function componentNets(ir: ProjectIR, designator: string): string[] {
  const names: string[] = [];
  for (const net of ir.nets) {
    if (net.connections.some((p) => p.designator === designator)) names.push(net.name);
  }
  return names;
}

/** 某器件连接到指定网络的引脚引用列表，如 ["U1.1"] */
export function pinsOnNet(ir: ProjectIR, designator: string, netName: string): string[] {
  const net = ir.nets.find((n) => n.name === netName);
  return (net?.connections ?? [])
    .filter((p) => p.designator === designator)
    .map((p) => `${p.designator}.${p.pinNumber}`);
}

/** 引脚引用 -> 引脚名（从网表来，PCB 侧只有引脚号时用） */
export function buildPinNameIndex(ir: ProjectIR): Map<string, string> {
  const index = new Map<string, string>();
  for (const net of ir.nets) {
    for (const pin of net.connections) {
      index.set(`${pin.designator}.${pin.pinNumber}`, pin.pinName);
    }
  }
  return index;
}

/** 把 "4k7" / "5.1K" / "5100" / "5R1" / "0R" 解析成欧姆数；无法解析返回 null */
export function parseResistance(value: string): number | null {
  const text = value.trim().replace(/\s+/g, "");
  if (!text) return null;

  // 4k7 / 5K1 / 1M2 / 5R1
  const infix = /^(\d+)([kKmMrR])(\d+)$/.exec(text);
  if (infix) {
    const base = Number(infix[1]);
    const unitChar = (infix[2] ?? "").toLowerCase();
    const fraction = Number(`0.${infix[3]}`);
    const multiplier = unitChar === "k" ? 1_000 : unitChar === "m" ? 1_000_000 : unitChar === "r" ? 1 : 0;
    if (multiplier === 0) return (base / 10) * 1000 + fraction * 1000; // r 单位极少见，按欧处理
    return (base + fraction) * multiplier;
  }

  const match = /^([\d.]+)\s*([kKmMrR]?)(?:Ω|ohm|欧)?$/i.exec(text);
  if (!match) return null;
  const number = Number(match[1]);
  if (!Number.isFinite(number)) return null;
  const unit = (match[2] ?? "").toLowerCase();
  const scale = unit === "k" ? 1_000 : unit === "m" ? 1_000_000 : 1;
  return number * scale;
}

/** TX/TXD/TX1 -> TX；RX/RXD/RX1 -> RX；其余返回 null */
export function uartDirection(pinName: string): "TX" | "RX" | null {
  const normalized = pinName.trim().toUpperCase().replace(/[_\-]/g, "");
  if (/^(ART)?(TX|TXD|TXDATA)\d*$/.test(normalized) || /^TXD?\d*$/.test(normalized)) return "TX";
  if (/^(ART)?(RX|RXD|RXDATA)\d*$/.test(normalized) || /^RXD?\d*$/.test(normalized)) return "RX";
  return null;
}

/** I2C 类网络名：SDA/SCL（允许前缀与数字后缀） */
export function i2cRole(netName: string): "SDA" | "SCL" | null {
  const normalized = netName.trim().toUpperCase();
  if (/(^|[_\-.])(SDA|SDA\d+|I2C_SDA\d*|SDA0)/.test(normalized)) return "SDA";
  if (/(^|[_\-.])(SCL|SCL\d+|I2C_SCL\d*|SCL0)/.test(normalized)) return "SCL";
  if (/^SDA\d*$/.test(normalized)) return "SDA";
  if (/^SCL\d*$/.test(normalized)) return "SCL";
  return null;
}

/** 供报告使用：把一组引用格式化成 "R1/R2/U3.8" */
export function formatRefs(finding: { refs: { designators: string[]; nets: string[]; pins: string[] } }): string {
  const uniq = [...new Set([...finding.refs.designators, ...finding.refs.pins, ...finding.refs.nets])];
  return uniq.join(", ");
}
