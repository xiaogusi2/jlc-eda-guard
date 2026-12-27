/** 单元测试用的最小 ProjectIR 构造器（不依赖 EDA / CLI / 网络）。 */
import type {
  ComponentIR,
  ComponentKind,
  NetIR,
  PcbComponentIR,
  PcbPadIR,
  PinNetIR,
  ProjectIR,
} from "../src/eprj3/types.js";

export interface PinSpec {
  designator: string;
  pinNumber: string;
  pinName: string;
}

export function pin(designator: string, pinNumber: string, pinName: string): PinSpec {
  return { designator, pinNumber, pinName };
}

export function makeNet(name: string, pins: PinSpec[]): NetIR {
  return {
    name,
    connections: pins.map(
      (p): PinNetIR => ({
        ref: `${p.designator}.${p.pinNumber}`,
        designator: p.designator,
        pinNumber: p.pinNumber,
        pinName: p.pinName,
      }),
    ),
  };
}

export interface ComponentSpec {
  designator: string;
  name?: string;
  value?: string;
  device?: string;
  footprint?: string;
  supplierPart?: string;
  lcscClass?: string;
  kind: ComponentKind;
  addIntoBom?: boolean;
  page?: string | null;
}

export function makeComponent(spec: ComponentSpec): ComponentIR {
  return {
    designator: spec.designator,
    name: spec.name ?? spec.designator,
    value: spec.value ?? "",
    footprint: spec.footprint ?? "",
    supplierPart: spec.supplierPart ?? "",
    manufacturerPart: "",
    manufacturer: "",
    lcscClass: spec.lcscClass ?? "",
    device: spec.device ?? spec.name ?? spec.designator,
    description: "",
    page: spec.page ?? "P1",
    addIntoBom: spec.addIntoBom ?? true,
    convertToPcb: true,
    kind: spec.kind,
    netlistId: `net-${spec.designator}`,
  };
}

export function makePad(
  primitiveId: string,
  padNumber: string,
  x: number,
  y: number,
  net: string,
): PcbPadIR {
  return { primitiveId, padNumber, x, y, net };
}

export function makePcbComponent(
  designator: string,
  pads: PcbPadIR[],
  x = 0,
  y = 0,
): PcbComponentIR {
  return { designator, name: designator, layer: 1, x, y, rotation: 0, pads };
}

export interface IrSpec {
  components?: ComponentIR[];
  nets?: NetIR[];
  pcb?: PcbComponentIR[];
}

export function makeIR(spec: IrSpec = {}): ProjectIR {
  return {
    projectMeta: {
      name: "unit-test",
      uuid: null,
      sourcePath: "C:/memory/unit-test.eprj3",
      extractedAt: "2026-01-01T00:00:00.000Z",
      schematicPages: [{ name: "P1", uuid: "page-1" }],
      pcb: { name: "PCB", uuid: "pcb-1" },
      boards: [{ name: "PCB", pcbUuid: "pcb-1" }],
    },
    components: spec.components ?? [],
    nets: spec.nets ?? [],
    pcb: { components: spec.pcb ?? [] },
    nativeDrc: { schematic: [], pcb: [], pcbState: "passed", warnings: [] },
  };
}
