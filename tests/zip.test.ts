/** 最小 ZIP 读取器：store/deflate 正常解包 + 越界/超限/不支持算法/加密条目。 */
import test from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { MAX_ZIP_ENTRY_BYTES, isZipBuffer, readZipEntries } from "../src/eco/zip.js";

interface ZipSpec {
  name: string;
  data: Buffer;
  method?: 0 | 8 | number;
  declaredUncomp?: number;
  flags?: number;
}

function buildZip(entries: ZipSpec[]): Buffer {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const method = entry.method ?? 0;
    const compressed = method === 8 ? deflateRawSync(entry.data) : entry.data;
    const uncompSize = entry.declaredUncomp ?? entry.data.length;
    const flags = entry.flags ?? 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(uncompSize, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, compressed);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(uncompSize, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += 30 + nameBuf.length + compressed.length;
  }
  const localData = Buffer.concat(chunks);
  const centralData = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralData.length, 12);
  eocd.writeUInt32LE(localData.length, 16);
  return Buffer.concat([localData, centralData, eocd]);
}

function patchCentral(buffer: Buffer, fieldOffset: number, value: number): Buffer {
  const copy = Buffer.from(buffer);
  const cdOffset = copy.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  copy.writeUInt32LE(value, cdOffset + fieldOffset);
  return copy;
}

test("isZipBuffer：按魔数识别 ZIP / 非 ZIP", () => {
  assert.equal(isZipBuffer(Buffer.from([0x50, 0x4b, 0x03, 0x04])), true);
  assert.equal(isZipBuffer(Buffer.from("PK\x05\x06", "latin1")), true);
  assert.equal(isZipBuffer(Buffer.from("PNG...", "utf8")), false);
  assert.equal(isZipBuffer(Buffer.alloc(0)), false);
});

test("readZipEntries：store 与 deflate 两种压缩方式均可解压，目录条目被忽略", () => {
  const entries = [
    { name: "pages/", data: Buffer.alloc(0), method: 0 as const },
    { name: "pages/P1.png", data: Buffer.from("PNG-1", "utf8"), method: 0 as const },
    { name: "pages/P2.png", data: Buffer.from("PNG-2-deflated-content", "utf8"), method: 8 as const },
  ];
  const parsed = readZipEntries(buildZip(entries));
  assert.deepEqual(parsed.map((e) => e.name), ["pages/P1.png", "pages/P2.png"]);
  assert.equal(parsed[0]?.data.toString("utf8"), "PNG-1");
  assert.equal(parsed[1]?.data.toString("utf8"), "PNG-2-deflated-content");
});

test("readZipEntries：非 ZIP 与缺少 EOCD 抛错", () => {
  assert.throws(() => readZipEntries(Buffer.from("not a zip")), /不是 ZIP 文件/);
  const zip = buildZip([{ name: "a.txt", data: Buffer.from("a") }]);
  assert.throws(() => readZipEntries(zip.subarray(0, zip.length - 22)), /缺少 EOCD/);
});

test("readZipEntries：中央目录 compSize 越界抛错（不静默截断）", () => {
  const zip = buildZip([{ name: "a.txt", data: Buffer.from("abcdef") }]);
  const bad = patchCentral(zip, 20, 999_999);
  assert.throws(() => readZipEntries(bad), /数据越界/);
});

test("readZipEntries：条目声明大小超过 50MB 上限抛错", () => {
  const zip = buildZip([{ name: "a.txt", data: Buffer.from("abc") }]);
  const bad = patchCentral(zip, 24, MAX_ZIP_ENTRY_BYTES + 1);
  assert.throws(() => readZipEntries(bad), /50MB 上限/);
});

test("readZipEntries：实际解压超过 50MB 上限抛错（ZIP 炸弹）", () => {
  const huge = Buffer.alloc(MAX_ZIP_ENTRY_BYTES + 1024, 0x41);
  // 头部声明 1024 字节（在限制内），实际解压结果超过 50MB，触发 maxOutputLength 护栏
  const zip = buildZip([{ name: "bomb.bin", data: huge, method: 8, declaredUncomp: 1024 }]);
  assert.throws(() => readZipEntries(zip), /解压超过.*50MB 上限|50MB 上限/);
});

test("readZipEntries：不支持的压缩方式与加密条目", () => {
  const zip = buildZip([{ name: "a.txt", data: Buffer.from("abc") }]);
  const badMethod = patchCentral(zip, 10, 99);
  assert.throws(() => readZipEntries(badMethod), /不支持的压缩方式 99/);
  const encrypted = buildZip([{ name: "a.txt", data: Buffer.from("abc"), flags: 0x1 }]);
  assert.deepEqual(readZipEntries(encrypted), []);
});
