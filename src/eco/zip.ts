/**
 * 极简 ZIP 读取器（仅用于多图页原理图截图导出时 getPngFile 返回的 ZIP）。
 * 只支持 store/deflate 两种压缩方式、不支持 ZIP64 / 加密；文件名按 UTF-8 解码。
 * 不引入任何第三方依赖（Node 内置 zlib）。
 */
import { inflateRawSync } from "node:zlib";

export interface ZipEntry {
  name: string;
  data: Buffer;
}

/** 单个条目解压后 / 存储数据的硬上限，防止 ZIP 炸弹耗尽内存。 */
export const MAX_ZIP_ENTRY_BYTES = 50 * 1024 * 1024;

/** 通过魔数判断是否为 ZIP（PK\x03\x04 / PK\x05\x06 / PK\x07\x08）。 */
export function isZipBuffer(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07)
  );
}

export function readZipEntries(buffer: Buffer): ZipEntry[] {
  if (!isZipBuffer(buffer)) throw new Error("不是 ZIP 文件");
  // 从尾部向前找 End Of Central Directory（0x06054b50），最多回退 64KB 注释区
  const minOffset = Math.max(0, buffer.length - 0x10000 - 22);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("ZIP 缺少 EOCD");

  const count = buffer.readUInt16LE(eocd + 10);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error("不支持 ZIP64");

  const entries: ZipEntry[] = [];
  let offset = cdOffset;
  for (let i = 0; i < count; i += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error("ZIP 中央目录损坏");
    }
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compSize = buffer.readUInt32LE(offset + 20);
    const uncompSize = buffer.readUInt32LE(offset + 24);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    offset += 46 + nameLen + extraLen + commentLen;

    if (flags & 0x1) continue; // 加密条目直接跳过
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`ZIP 本地文件头损坏：${name}`);
    }
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart > buffer.length || compSize > buffer.length - dataStart) {
      throw new Error(`ZIP 条目数据越界：${name}（compSize=${String(compSize)}）`);
    }
    if (uncompSize > MAX_ZIP_ENTRY_BYTES || compSize > MAX_ZIP_ENTRY_BYTES) {
      throw new Error(`ZIP 条目超过 ${String(MAX_ZIP_ENTRY_BYTES / 1024 / 1024)}MB 上限：${name}`);
    }
    const compressed = buffer.subarray(dataStart, dataStart + compSize);

    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(compressed);
    } else if (method === 8) {
      try {
        data = inflateRawSync(compressed, { maxOutputLength: MAX_ZIP_ENTRY_BYTES });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/maxOutputLength|buffer/i.test(message) || error instanceof RangeError) {
          throw new Error(`ZIP 条目解压超过 ${String(MAX_ZIP_ENTRY_BYTES / 1024 / 1024)}MB 上限：${name}（${message}）`);
        }
        throw new Error(`ZIP 条目解压失败：${name}（${message}）`);
      }
    } else {
      throw new Error(`ZIP 不支持的压缩方式 ${method}（${name}）`);
    }
    if (!name.endsWith("/")) entries.push({ name, data });
  }
  return entries;
}
