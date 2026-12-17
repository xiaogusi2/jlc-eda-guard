/** ECO 数据结构：修改清单（Diff）、执行结果、快照。 */

export type EcoPatchKind = "set-value" | "set-lcsc" | "add-cc-pulldown" | "add-i2c-pullup";

export interface EcoPatch {
  id: string;
  kind: EcoPatchKind;
  /** 修改对象（位号或网络名） */
  target: string;
  title: string;
  /** 人类可读的 diff 说明 */
  detail: string;
  /** 期望复检后消失的问题 */
  fixExpectation: string;
  params: Record<string, string | number>;
  /** 自动推断值的可信度（仅 --auto-values 生成 set-value 时出现，0~1） */
  confidence?: number;
}

export interface EcoPlan {
  schemaVersion: 1;
  projectPath: string;
  createdAt: string;
  patches: EcoPatch[];
  summary: {
    total: number;
    byKind: Record<string, number>;
  };
  /** 不做自动修改、仅作为报告建议的值（例如缺值的去耦电容） */
  suggestions?: Array<{ designator: string; value: string; reason: string }>;
  /** 未能自动处理的原因说明（例如找不到可信的局部电源网络） */
  notes?: string[];
}

export interface EcoPatchResult {
  id: string;
  kind: EcoPatchKind;
  target: string;
  ok: boolean;
  message: string;
  /** 执行脚本返回的原始证据（新位号、新 primitiveId、落盘文件等） */
  evidence: Record<string, unknown> | null;
}

export interface EcoSnapshot {
  backupDir: string;
  createdAt: string;
  files: number;
  /** 本次快照后按保留策略清理掉的旧备份数量 */
  pruned?: number;
}

export interface SnapshotOptions {
  allowWide?: boolean;
  maxFiles?: number;
  maxBytes?: number;
}

export interface EcoPcbSyncResult {
  /** 是否尝试过同步（没有任何成功补丁时为 false） */
  attempted: boolean;
  ok: boolean;
  message: string;
  evidence: Record<string, unknown> | null;
}

export interface EcoApplyResult {
  snapshot: EcoSnapshot | null;
  screenshotBefore: string | null;
  screenshotAfter: string | null;
  results: EcoPatchResult[];
  pcbSync: EcoPcbSyncResult | null;
}
