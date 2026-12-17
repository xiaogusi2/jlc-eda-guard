/** IR 缓存：工程指纹变动 / schemaVersion / sourcePath 失配都不应命中旧缓存。 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { LcedaClient } from "../src/eda-bridge/client.js";
import { IR_CACHE_SCHEMA_VERSION, cacheKeyPath, extractProjectIR } from "../src/eprj3/ir-extractor.js";
import { projectFingerprint } from "../src/core/project-scope.js";
import { makeIR } from "./helpers.js";

function fakeClient(workDir: string): LcedaClient {
  return {
    workDir,
    withSession: async () => {
      throw new Error("FAKE_CLIENT_CALLED");
    },
  } as unknown as LcedaClient;
}

function setup(): { root: string; project: string; cacheDir: string; workDir: string } {
  const root = mkdtempSync(join(tmpdir(), "jlc-cache-"));
  const projectDir = join(root, "proj");
  mkdirSync(join(projectDir, "sch", "p1"), { recursive: true });
  const project = join(projectDir, "proj.eprj3");
  writeFileSync(project, "{}", "utf8");
  writeFileSync(join(projectDir, "sch", "p1", "p1.esch2"), "schematic-v1", "utf8");
  return { root, project, cacheDir: join(root, "cache"), workDir: join(root, "work") };
}

function writeCache(cacheDir: string, project: string, overrides: Record<string, unknown> = {}): string {
  const abs = resolve(project);
  const fingerprint = projectFingerprint(abs);
  const cachePath = cacheKeyPath(abs, fingerprint, cacheDir);
  mkdirSync(cacheDir, { recursive: true });
  const payload = {
    schemaVersion: IR_CACHE_SCHEMA_VERSION,
    sourcePath: abs,
    ir: makeIR(),
    netlistPath: "",
    cachePath,
    fromCache: false,
    ...overrides,
  };
  writeFileSync(cachePath, JSON.stringify(payload), "utf8");
  return cachePath;
}

test("projectFingerprint：工程子文件大小/mtime 变动后指纹变化", () => {
  const { root, project } = setup();
  const fp1 = projectFingerprint(project);
  assert.match(fp1, /^[0-9a-f]{16}$/);
  const file = join(root, "proj", "sch", "p1", "p1.esch2");
  writeFileSync(file, "schematic-v2-longer", "utf8");
  const future = Date.now() / 1000 + 10;
  utimesSync(file, future, future);
  const fp2 = projectFingerprint(project);
  assert.notEqual(fp1, fp2);
  assert.notEqual(cacheKeyPath(project, fp1, join(root, "cache")), cacheKeyPath(project, fp2, join(root, "cache")));
  rmSync(root, { recursive: true, force: true });
});

test("cache：schemaVersion/sourcePath 正确时命中缓存（不启动 EDA）", async () => {
  const { root, project, cacheDir, workDir } = setup();
  writeCache(cacheDir, project);
  const result = await extractProjectIR(fakeClient(workDir), project, { cacheDir });
  assert.equal(result.fromCache, true);
  assert.equal(result.ir.projectMeta.name, "unit-test");
  rmSync(root, { recursive: true, force: true });
});

test("cache：schemaVersion 失配则丢弃缓存并重新提取", async () => {
  const { root, project, cacheDir, workDir } = setup();
  writeCache(cacheDir, project, { schemaVersion: IR_CACHE_SCHEMA_VERSION - 1 });
  await assert.rejects(
    () => extractProjectIR(fakeClient(workDir), project, { cacheDir }),
    /FAKE_CLIENT_CALLED/,
  );
  rmSync(root, { recursive: true, force: true });
});

test("cache：sourcePath 不一致也丢弃缓存", async () => {
  const { root, project, cacheDir, workDir } = setup();
  writeCache(cacheDir, project, { sourcePath: "C:/somewhere/else.eprj3" });
  await assert.rejects(
    () => extractProjectIR(fakeClient(workDir), project, { cacheDir }),
    /FAKE_CLIENT_CALLED/,
  );
  rmSync(root, { recursive: true, force: true });
});

test("cache：工程子文件被修改后指纹改变，不再命中旧缓存", async () => {
  const { root, project, cacheDir, workDir } = setup();
  writeCache(cacheDir, project);
  const file = join(root, "proj", "sch", "p1", "p1.esch2");
  writeFileSync(file, "schematic-v2-longer", "utf8");
  const future = Date.now() / 1000 + 10;
  utimesSync(file, future, future);
  await assert.rejects(
    () => extractProjectIR(fakeClient(workDir), project, { cacheDir }),
    /FAKE_CLIENT_CALLED/,
  );
  rmSync(root, { recursive: true, force: true });
});

test("cache：损坏的缓存 JSON 被丢弃", async () => {
  const { root, project, cacheDir, workDir } = setup();
  const cachePath = writeCache(cacheDir, project);
  writeFileSync(cachePath, "{not-json", "utf8");
  await assert.rejects(
    () => extractProjectIR(fakeClient(workDir), project, { cacheDir }),
    /FAKE_CLIENT_CALLED/,
  );
  rmSync(root, { recursive: true, force: true });
});
