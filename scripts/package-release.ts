/**
 * 打 Release 压缩包（无需额外依赖）：
 *   npm run release:pack（默认每次都会先执行 npm run build，只有显式 --skip-build 才跳过）
 * 产物：dist-release/jlc-eda-guard-v<version>.zip
 * 包内带编译后的 dist/（只需 Node.js 20+ 即可运行一键体检，无需 npm install）。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readZipEntries } from "../src/eco/zip.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name: string; version: string };
const tag = `v${pkg.version}`;
const outDir = join(root, "dist-release");
const outFile = join(outDir, `${pkg.name}-${tag}.zip`);

function runNpmBuild(): void {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(npm, ["run", "build"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
  if (result.status !== 0) throw new Error("npm run build 失败，无法打包 Release");
}

function collectFiles(dir: string, prefix: string, out: Array<{ name: string; data: Buffer }>): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      collectFiles(full, `${prefix}/${name}`, out);
    } else if (stat.isFile()) {
      out.push({ name: `${prefix}/${name}`, data: readFileSync(full) });
    }
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 极简 store ZIP 写入器（无压缩；UTF-8 文件名；兼容资源管理器 / Expand-Archive / unzip）。 */
function buildZip(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name.replace(/\\/g, "/"), "utf8");
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, entry.data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + entry.data.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

if (!process.argv.slice(2).includes("--skip-build")) runNpmBuild();
else console.log("已指定 --skip-build，跳过 npm run build（使用现有 dist/）");
const entries: Array<{ name: string; data: Buffer }> = [];

// 编译后的运行时代码（纯 Node 内置模块，无需依赖）
collectFiles(join(root, "dist"), "dist", entries);

// 运行所需的配置、字典、文档与一键脚本
const singleFiles = [
  "package.json",
  "README.md",
  "SKILL.md",
  "LICENSE",
  "CHANGELOG.md",
  ".env.example",
  "一键体检.cmd",
  "scripts/one-click-check.ps1",
  "data/jlc-basic-parts.json",
  "data/ai-models.example.json",
  "docs/benchmark.md",
  "docs/compat.md",
  "docs/demo-script.md",
  "docs/phase0-baseline.md",
  "docs/screenshots/report-preview.png",
];
for (const rel of singleFiles) {
  const full = join(root, rel);
  if (!existsSync(full)) throw new Error(`Release 缺少必要文件：${rel}`);
  entries.push({ name: rel.replace(/\\/g, "/"), data: readFileSync(full) });
}

entries.sort((a, b) => a.name.localeCompare(b.name));
const zip = buildZip(entries);
// 写盘前用项目自带的 ZIP 读取器做一次自检，避免打出坏包
const checked = readZipEntries(zip);
if (checked.length !== entries.length) throw new Error(`Release ZIP 自检失败：${checked.length} != ${entries.length}`);

mkdirSync(outDir, { recursive: true });
if (existsSync(outFile)) rmSync(outFile);
writeFileSync(outFile, zip);
const totalBytes = entries.reduce((sum, item) => sum + item.data.length, 0);
console.log(`Release 包已生成：${relative(root, outFile)}（${entries.length} 个文件，原始 ${(totalBytes / 1024).toFixed(1)} KB，ZIP ${(zip.length / 1024).toFixed(1)} KB）`);
