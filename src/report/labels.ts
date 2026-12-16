/** 结论分级的统一展示文案：只有存在 error 才是“不通过”，仅警告为“有警告（建议核对）”。 */
export type Verdict = "pass" | "warn" | "fail";

export function verdictLabel(verdict: Verdict): string {
  return verdict === "pass" ? "✅ 通过" : verdict === "warn" ? "⚠️ 有警告（建议核对）" : "❌ 不通过";
}

/** 无 emoji 的纯文本版本（用于表格/终端/Markdown 列表）。 */
export function verdictPlain(verdict: Verdict): string {
  return verdict === "pass" ? "通过" : verdict === "warn" ? "有警告（建议核对）" : "不通过";
}
