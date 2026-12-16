/**
 * 立创 BOM 审计：抓出缺立创编号、缺参数值、使用扩展库（非基础库）的物料，
 * 在「同类型 + 同封装 + 电气规格兼容」前提下推荐基础库平替，并估算 SMT 换料费节省。
 *
 * 口径说明（写进报告，避免把估算当承诺）：
 *  - 换料费：嘉立创 SMT 对每颗唯一扩展物料收换料费，这里按 ¥3/颗/单估算；
 *  - 物料价：种子字典价格是千片参考价，只用于量级对比；
 *  - 只有「能证明兼容」才给平替，证明不了就只报问题、不给建议。
 */
import type { ComponentIR, ProjectIR } from "../eprj3/types.js";
import {
  findSubstitute,
  isBasicClass,
  isExtendedClass,
  loadDictionary,
  normalizePackage,
  type BasicPartDictionary,
  type SubstitutionMatch,
} from "./dictionary.js";

export type BomIssueCode = "MISSING_LCSC" | "MISSING_VALUE" | "EXTENDED_PART" | "UNKNOWN_CLASS";

export interface BomRecommendation {
  lcsc: string;
  description: string;
  package: string;
  price: number;
  reason: string;
}

export interface BomItem {
  designator: string;
  name: string;
  value: string;
  footprint: string;
  package: string;
  supplierPart: string;
  lcscClass: string;
  kind: string;
  page: string;
  included: boolean;
  issues: BomIssueCode[];
  recommendation: BomRecommendation | null;
}

export interface BomAudit {
  schemaVersion: 1;
  dictionary: {
    source: string;
    updatedAt: string;
    partCount: number;
    disclaimer: string;
  };
  assumptions: BasicPartDictionary["assumptions"];
  items: BomItem[];
  totals: {
    componentCount: number;
    uniquePartCount: number;
    missingLcsc: number;
    missingValue: number;
    extendedOrUnknown: number;
    substitutableCount: number;
    /** 每颗唯一扩展物料换料费估算（同一单内只收一次） */
    changeoverFeePerPart: number;
    /** 把可平替物料全部换掉后，单次下单预计省下的换料费 */
    estimatedChangeoverSaving: number;
    /** 平替物料单板物料成本（参考价，非节省） */
    substituteMaterialCostPerBoard: number;
  };
  substitutionGroups: Array<{
    fromLcsc: string;
    fromDescription: string;
    toLcsc: string;
    toDescription: string;
    designators: string[];
    price: number;
  }>;
}

const VALUE_KINDS = new Set(["resistor", "capacitor", "inductor"]);

function text(value: unknown): string {
  return value === null || value === undefined ? "" : String(value).trim();
}

function hasValue(component: ComponentIR): boolean {
  return text(component.value) !== "";
}

export function auditBom(project: ProjectIR, dictionary?: BasicPartDictionary): BomAudit {
  const dict = dictionary ?? loadDictionary();
  const fee = dict.assumptions.smtChangeoverFeePerPart;

  const items: BomItem[] = project.components.map((component) => {
    const included = component.addIntoBom !== false;
    const issues: BomIssueCode[] = [];
    const value = text(component.value);
    const supplierPart = text(component.supplierPart);
    const lcscClass = text(component.lcscClass);
    const pkg = normalizePackage(text(component.footprint) || text(component.name));

    const needsValue = VALUE_KINDS.has(component.kind) && !hasValue(component);
    if (needsValue) issues.push("MISSING_VALUE");
    if (included && supplierPart === "") issues.push("MISSING_LCSC");
    if (included && supplierPart !== "" && !isBasicClass(lcscClass)) {
      issues.push(isExtendedClass(lcscClass) ? "EXTENDED_PART" : "UNKNOWN_CLASS");
    }

    const match: SubstitutionMatch | null = included && issues.length > 0 ? findSubstitute(dict, component) : null;
    const recommendation: BomRecommendation | null = match
      ? {
          lcsc: match.part.lcsc,
          description: match.part.description,
          package: match.part.package,
          price: match.part.price,
          reason: match.reason,
        }
      : null;

    return {
      designator: text(component.designator),
      name: text(component.name),
      value,
      footprint: text(component.footprint),
      package: pkg,
      supplierPart,
      lcscClass,
      kind: component.kind,
      page: text(component.page),
      included,
      issues,
      recommendation,
    };
  });

  const includedItems = items.filter((item) => item.included);
  const uniqueKeys = new Set(includedItems.map((item) => `${item.kind}|${item.package}|${item.value}|${item.supplierPart}`));
  const substitutable = includedItems.filter((item) => item.recommendation !== null);

  const groups = new Map<string, BomAudit["substitutionGroups"][number]>();
  for (const item of substitutable) {
    const rec = item.recommendation;
    if (!rec) continue;
    const key = `${item.supplierPart}|${rec.lcsc}`;
    const existing = groups.get(key);
    if (existing) {
      existing.designators.push(item.designator);
      continue;
    }
    groups.set(key, {
      fromLcsc: item.supplierPart || "(空)",
      fromDescription: `${item.name} ${item.value}`.trim(),
      toLcsc: rec.lcsc,
      toDescription: rec.description,
      designators: [item.designator],
      price: rec.price,
    });
  }
  const substitutionGroups = [...groups.values()];

  const materialCost = substitutionsOf(substitutable);

  return {
    schemaVersion: 1,
    dictionary: {
      source: dict.source,
      updatedAt: dict.updatedAt,
      partCount: dict.parts.length,
      disclaimer: dict.disclaimer,
    },
    assumptions: dict.assumptions,
    items,
    totals: {
      componentCount: includedItems.length,
      uniquePartCount: uniqueKeys.size,
      missingLcsc: includedItems.filter((item) => item.issues.includes("MISSING_LCSC")).length,
      missingValue: includedItems.filter((item) => item.issues.includes("MISSING_VALUE")).length,
      extendedOrUnknown: includedItems.filter(
        (item) => item.issues.includes("EXTENDED_PART") || item.issues.includes("UNKNOWN_CLASS"),
      ).length,
      substitutableCount: substitutable.length,
      changeoverFeePerPart: fee,
      estimatedChangeoverSaving: substitutionGroups.length * fee,
      substituteMaterialCostPerBoard: Number(materialCost.toFixed(4)),
    },
    substitutionGroups,
  };
}

function substitutionsOf(items: BomItem[]): number {
  return items.reduce((sum, item) => sum + (item.recommendation?.price ?? 0), 0);
}

/** 未解决问题数（报告结论用）：缺值 + 缺编号 + 扩展/未知库。 */
export function bomIssueCount(audit: BomAudit): number {
  return audit.items.filter((item) => item.included && item.issues.length > 0).length;
}
