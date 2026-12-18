/** 快照备份范围/预算/过滤/清理策略测试（不依赖 EDA）。 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createSnapshot, pruneSnapshots } from "../src/eco/apply.js";
import { SNAPSHOT_MARKER } from "../src/core/project-scope.js";

function markSnapshot(dir: string, project = "proj"): void {
  writeFileSync(join(dir, SNAPSHOT_MARKER), JSON.stringify({ project, createdAt: new Date().toISOString() }), "utf8");
}

function tempRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeProject(dir: string, name = "proj.eprj3"): string {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, name);
  writeFileSync(p, "{}", "utf8");
  return p;
}

test("createSnapshot：公共目录（桌面/主目录）拒绝备份，不复制任何文件", () => {
  const backupRoot = join(tempRoot("jlc-bk-pub-"), "backups");
  const desktopProject = join(homedir(), "Desktop", "single.eprj3");
  assert.throws(() => createSnapshot(desktopProject, backupRoot), /独立文件夹/);
  assert.equal(existsSync(backupRoot), false);
  assert.throws(() => createSnapshot(join(homedir(), "single.eprj3"), backupRoot), /独立文件夹/);
});

test("createSnapshot：目录内多个 .eprj3 默认拒绝，allowWide 才放行", () => {
  const root = tempRoot("jlc-bk-multi-");
  const projectDir = join(root, "proj");
  const p = makeProject(projectDir, "a.eprj3");
  makeProject(projectDir, "b.eprj3");
  const backupRoot = join(root, "backups");
  assert.throws(() => createSnapshot(p, backupRoot), /2 个 \.eprj3|\.eprj3 文件/);
  assert.throws(() => createSnapshot(p, backupRoot), /--force-backup/);
  assert.equal(existsSync(backupRoot), false);
  const snap = createSnapshot(p, backupRoot, { allowWide: true });
  assert.equal(snap.files, 2);
});

test("createSnapshot：文件数/大小预算超限拒绝，allowWide 或放宽预算才放行", () => {
  const root = tempRoot("jlc-bk-budget-");
  const projectDir = join(root, "proj");
  const p = makeProject(projectDir);
  for (let i = 0; i < 4; i += 1) writeFileSync(join(projectDir, `f${i}.txt`), "x".repeat(100), "utf8");
  const backupRoot = join(root, "backups");
  assert.throws(() => createSnapshot(p, backupRoot, { maxFiles: 2 }), /文件数超过.*预算/);
  assert.throws(() => createSnapshot(p, backupRoot, { maxBytes: 50 }), /大小超过.*预算/);
  const snap = createSnapshot(p, backupRoot, { allowWide: true });
  assert.equal(snap.files, 5);
  const relaxed = createSnapshot(p, join(root, "backups2"), { maxFiles: 10, maxBytes: 1024 * 1024 });
  assert.equal(relaxed.files, 5);
});

test("createSnapshot：filter 排除 .git/node_modules/data/tmp/dist 等非工程目录，只备份工程文件", () => {
  const root = tempRoot("jlc-bk-filter-");
  const projectDir = join(root, "proj");
  const p = makeProject(projectDir);
  writeFileSync(join(projectDir, "sch.esch2"), "sch", "utf8");
  mkdirSync(join(projectDir, "pcb"), { recursive: true });
  writeFileSync(join(projectDir, "pcb", "pcb.epcb2"), "pcb", "utf8");
  for (const excluded of [".git", "node_modules", "data", "tmp", "dist", ".vscode", "__pycache__"]) {
    mkdirSync(join(projectDir, excluded), { recursive: true });
    writeFileSync(join(projectDir, excluded, "noise.bin"), "noise", "utf8");
  }
  const snap = createSnapshot(p, join(root, "backups"));
  assert.equal(snap.files, 3);
  assert.ok(existsSync(join(snap.backupDir, "proj.eprj3")));
  assert.ok(existsSync(join(snap.backupDir, "sch.esch2")));
  assert.ok(existsSync(join(snap.backupDir, "pcb", "pcb.epcb2")));
  for (const excluded of [".git", "node_modules", "data", "tmp", "dist", ".vscode", "__pycache__"]) {
    assert.equal(existsSync(join(snap.backupDir, excluded)), false, `不应复制 ${excluded}`);
  }
});

test("pruneSnapshots：只清理带标记的目录，并按工程分组保留最近 keep 份；未标记目录永不删除", () => {
  const root = tempRoot("jlc-bk-prune-");
  const backupRoot = join(root, "backups");
  mkdirSync(backupRoot, { recursive: true });
  const base = Date.now() / 1000 - 1000;
  for (let i = 0; i < 5; i += 1) {
    const dir = join(backupRoot, `snap-${i}`);
    mkdirSync(dir);
    markSnapshot(dir, "projA");
    utimesSync(dir, base + i * 10, base + i * 10);
  }
  for (let i = 0; i < 3; i += 1) {
    const dir = join(backupRoot, `other-${i}`);
    mkdirSync(dir);
    markSnapshot(dir, "projB");
    utimesSync(dir, base + i * 10, base + i * 10);
  }
  mkdirSync(join(backupRoot, "user-dir"));
  writeFileSync(join(backupRoot, "user-dir", "keep.txt"), "keep", "utf8");
  const removed = pruneSnapshots(backupRoot, { keep: 2 });
  // 未指定工程时按工程分组各自清理：projA 5 份保留 2（删 snap-0/1/2），projB 3 份保留 2（删 other-0）
  assert.deepEqual(removed.sort(), ["other-0", "snap-0", "snap-1", "snap-2"]);
  assert.deepEqual(readdirSync(backupRoot).sort(), ["other-1", "other-2", "snap-3", "snap-4", "user-dir"]);
  // 按工程分组：projA 的清理不会影响 projB
  assert.equal(existsSync(join(backupRoot, "other-1")), true);
  // 指定 project 只清理该工程
  const removedB = pruneSnapshots(backupRoot, { keep: 1, project: "projB" });
  assert.deepEqual(removedB.sort(), ["other-1"]);
  assert.equal(existsSync(join(backupRoot, "user-dir", "keep.txt")), true);
  assert.deepEqual(pruneSnapshots(join(root, "missing")), []);
  rmSync(root, { recursive: true, force: true });
});

test("createSnapshot：每次备份后自动保留最近 20 份", () => {
  const root = tempRoot("jlc-bk-auto-");
  const projectDir = join(root, "proj");
  const p = makeProject(projectDir);
  const backupRoot = join(root, "backups");
  mkdirSync(backupRoot, { recursive: true });
  const base = Date.now() / 1000 - 10_000;
  for (let i = 0; i < 20; i += 1) {
    const dir = join(backupRoot, `old-${String(i).padStart(2, "0")}`);
    mkdirSync(dir);
    markSnapshot(dir, "proj");
    utimesSync(dir, base + i * 10, base + i * 10);
  }
  const snap = createSnapshot(p, backupRoot);
  assert.equal(snap.pruned, 1);
  assert.equal(readdirSync(backupRoot).length, 20);
  assert.ok(existsSync(snap.backupDir));
  assert.equal(existsSync(join(backupRoot, "old-00")), false);
});
