/**
 * 极简 .env 加载器（无第三方依赖）：
 *   - 从工作目录读取 .env（KEY=VALUE，支持 export 前缀、单/双引号、行尾 # 注释）；
 *   - 不覆盖进程已有的环境变量（shell 显式设置优先）；
 *   - 加载后 AI_BASE_URL / AI_API_KEY / AI_MODEL / LCEDA_CLI 等对所有模块可见。
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export function loadDotEnv(filePath: string = resolve(process.cwd(), ".env")): string[] {
  if (!existsSync(filePath)) return [];
  let text = readFileSync(filePath, "utf8");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const loaded: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1] ?? "";
    let value = (match[2] ?? "").trim();
    if (value.startsWith('"') || value.startsWith("'")) {
      const quote = value[0] ?? '"';
      const end = value.indexOf(quote, 1);
      value = end >= 0 ? value.slice(1, end) : value.slice(1);
      if (quote === '"') {
        value = value.replace(/\\n/g, "\n").replace(/\\r/g, "\r").replace(/\\t/g, "\t");
      }
    } else {
      const hash = value.indexOf(" #");
      if (hash >= 0) value = value.slice(0, hash).trimEnd();
    }
    if (process.env[key] === undefined || process.env[key] === "") {
      process.env[key] = value;
      loaded.push(key);
    }
  }
  return loaded;
}
