/**
 * ProjectIR：与 EDA 无关的标准化中间表示。
 * 所有规则的唯一输入；单位统一为 mm、坐标原点沿用 PCB 原生坐标系。
 */

export interface PointMm {
  x: number;
  y: number;
}

export interface SchematicPageRef {
  name: string;
  uuid: string;
}

export interface PcbDocRef {
  name: string;
  uuid: string;
}

export interface ProjectMeta {
  /** 工程友好名（project.friendlyName） */
  name: string;
  /** 工程 uuid */
  uuid: string | null;
  /** 源 .eprj3 绝对路径 */
  sourcePath: string;
  /** 提取时间 ISO 字符串 */
  extractedAt: string;
  /** 原理图页（按工程树顺序） */
  schematicPages: SchematicPageRef[];
  /** PCB 文档；无 PCB 的工程为 null */
  pcb: PcbDocRef | null;
  /** 板子（一块工程可能有多个板） */
  boards: Array<{ name: string; pcbUuid: string | null }>;
}

export type ComponentKind = "resistor" | "capacitor" | "inductor" | "diode" | "ic" | "connector" | "other";

export interface ComponentIR {
  /** 位号，如 R1 / U3 / DC1 */
  designator: string;
  /** 器件名（网表 Name，为空时回退 DeviceName） */
  name: string;
  /** 阻容感等的参数值，如 5.1k / 100nF / 47nF；无值为空串 */
  value: string;
  /** 封装名 */
  footprint: string;
  /** 立创商城编号（Supplier Part），如 C263197 */
  supplierPart: string;
  /** 制造商编号 */
  manufacturerPart: string;
  /** 制造商 */
  manufacturer: string;
  /** 立创分类：Basic Part / Extended Part */
  lcscClass: string;
  /** 器件库名（DeviceName） */
  device: string;
  /** 描述 */
  description: string;
  /** 所属原理图页名（来自画布遍历；无法确定时为 null） */
  page: string | null;
  /** 是否进入 BOM */
  addIntoBom: boolean;
  /** 是否转为 PCB */
  convertToPcb: boolean;
  /** 粗略器件类型，由位号前缀 + 封装推断 */
  kind: ComponentKind;
  /** 网表中的唯一 id（gge*） */
  netlistId: string;
}

/** 单个引脚 → 网络归属 */
export interface PinNetIR {
  /** 位号.引脚号，如 U3.8 */
  ref: string;
  designator: string;
  pinNumber: string;
  /** 引脚名，如 VCC+ / OUT / CC1 */
  pinName: string;
}

export interface NetIR {
  name: string;
  connections: PinNetIR[];
}

export interface PcbPadIR {
  /** 焊盘图元 ID（如 e94e2），对应 PCB DRC 违规项里的 obj1/obj2 */
  primitiveId: string;
  padNumber: string;
  x: number;
  y: number;
  net: string;
}

export interface PcbComponentIR {
  designator: string;
  name: string;
  layer: number;
  x: number;
  y: number;
  rotation: number;
  pads: PcbPadIR[];
}

export type DrcSeverity = "error" | "warn" | "info";

export interface SchematicDrcIssueIR {
  page: string;
  pageUuid: string;
  severity: DrcSeverity;
  /** 规则名，如 FLAGTONET / ATTRMATCHCODE */
  rule: string;
  /** 官方给的原始级别字符串，如 warn / error */
  rawType: string;
  /** 关联位号（从 primitive name 解析） */
  designators: string[];
  /** 关联图元名原样，如 U1($1I4682) */
  primitives: string[];
}

export interface PcbPadRef {
  designator: string;
  padNumber: string;
  net: string;
}

export interface PcbDrcIssueIR {
  severity: DrcSeverity;
  rule: string;
  errorType: string;
  explanation: string;
  /** mil 原值转 mm */
  position: PointMm;
  designators: string[];
  globalIndex: string;
  /** 官方给出的关联对象原样（obj1/obj2：焊盘或网络图元 ID） */
  obj1: string;
  obj1Type: string;
  obj2: string;
  obj2Type: string;
  /** obj1 若为焊盘，则解析成位号.焊盘（网络） */
  padRef: PcbPadRef | null;
  padRef2: PcbPadRef | null;
}

export interface NativeDrcIR {
  schematic: SchematicDrcIssueIR[];
  pcb: PcbDrcIssueIR[];
  pcbState: "passed" | "failed" | "unknown";
  /** 提取阶段的告警（例如某图页打不开、DRC 未执行） */
  warnings: string[];
}

export interface ProjectIR {
  projectMeta: ProjectMeta;
  components: ComponentIR[];
  nets: NetIR[];
  pcb: {
    components: PcbComponentIR[];
  };
  nativeDrc: NativeDrcIR;
}
