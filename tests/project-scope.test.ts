/** 公共目录判定：目标目录自身所在盘符的根（含非系统盘）一律拒绝。 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isPublicDirectory } from "../src/core/project-scope.js";

test("isPublicDirectory：盘符根目录（含 D:\\、E:\\ 等非系统盘）判定为公共目录", () => {
  if (process.platform === "win32") {
    assert.equal(isPublicDirectory("C:\\"), true);
    assert.equal(isPublicDirectory("D:\\"), true);
    assert.equal(isPublicDirectory("E:\\"), true);
    assert.equal(isPublicDirectory("D:\\Projects\\board"), false);
  } else {
    assert.equal(isPublicDirectory("/"), true);
  }
});

test("isPublicDirectory：普通临时工程目录不是公共目录", () => {
  const root = mkdtempSync(join(tmpdir(), "jlc-scope-"));
  try {
    assert.equal(isPublicDirectory(root), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
