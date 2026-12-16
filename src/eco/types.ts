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
