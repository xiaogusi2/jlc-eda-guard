/** lceda-pro 自动探测与用户路径记忆（纯文本解析 / 配置读写，不启动 EDA）。 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  CliError,
  commonCliCandidates,
  detectCliPath,
  ensureCliPath,
  getCliConfigPath,
  parseRegistryCliCandidates,
  readStoredCliPath,
  saveStoredCliPath,
} from "../src/eda-bridge/cli.js";

function withEnv(temp: Record<string, string | undefined>, fn: () => void | Promise<void>): Promise<void> {
  const saved = new Map<string, string | undefined>();
  for (const key of Object.keys(temp)) {
    saved.set(key, process.env[key]);
    const value = temp[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const restore = (): void => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  return Promise.resolve()
    .then(fn)
    .finally(restore);
}

test("parseRegistryCliCandidates：解析 DisplayIcon / InstallLocation / App Paths，忽略无关项", () => {
  const text = [
    "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\JLCEDA Pro",
    "    DisplayName    REG_SZ    JLCEDA Pro",
    '    DisplayIcon    REG_SZ    "C:\\Program Files\\lceda-pro\\lceda-pro.exe",0',
    "    InstallLocation    REG_SZ    D:\\Tools\\lceda-pro",
    "",
    "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\lceda-pro.exe",
    "    (Default)    REG_SZ    E:\\CloudDownloads\\lceda-pro\\lceda-pro.exe",
    "",
    "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\OtherApp",
    "    DisplayName    REG_SZ    Something Else",
    "    DisplayIcon    REG_SZ    C:\\Other\\other.exe,0",
    "    InstallLocation    REG_SZ    C:\\Other",
  ].join("\r\n");
  const candidates = parseRegistryCliCandidates(text);
  assert.ok(candidates.includes("C:\\Program Files\\lceda-pro\\lceda-pro.exe"));
  assert.ok(candidates.includes("E:\\CloudDownloads\\lceda-pro\\lceda-pro.exe"));
  assert.ok(candidates.includes(join("D:\\Tools\\lceda-pro", "lceda-pro.exe")));
  assert.ok(!candidates.some((item) => /other\.exe/i.test(item)));
});

test("配置记忆：saveStoredCliPath 写入 JLC_EDA_GUARD_CONFIG，readStoredCliPath 只返回仍存在的路径", async () => {
  const root = mkdtempSync(join(tmpdir(), "jlc-detect-"));
  const configPath = join(root, "config.json");
  const exe = join(root, "lceda-pro.exe");
  writeFileSync(exe, "", "utf8");
  try {
    await withEnv({ JLC_EDA_GUARD_CONFIG: configPath }, () => {
      assert.equal(getCliConfigPath(), configPath);
      assert.equal(readStoredCliPath(), null);
      const written = saveStoredCliPath(exe);
      assert.equal(written, configPath);
      assert.equal(readStoredCliPath(), resolve(exe));
      rmSync(exe);
      assert.equal(readStoredCliPath(), null);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("detectCliPath：LCEDA_CLI 显式设置且有效时优先，并标记 source=env", async () => {
  const root = mkdtempSync(join(tmpdir(), "jlc-detect-env-"));
  const exe = join(root, "lceda-pro.exe");
  mkdirSync(root, { recursive: true });
  writeFileSync(exe, "", "utf8");
  try {
    await withEnv({ LCEDA_CLI: exe, JLC_EDA_GUARD_CONFIG: join(root, "config.json") }, () => {
      const detection = detectCliPath();
      assert.deepEqual(detection, { path: exe, source: "env" });
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("detectCliPath：LCEDA_CLI 显式设置但路径无效时抛 CLI_PATH_INVALID（不回退）", async () => {
  const missing = join(tmpdir(), "definitely-not-a-real-lceda-pro.exe");
  await withEnv({ LCEDA_CLI: missing, JLC_EDA_GUARD_CONFIG: join(tmpdir(), "unused-config.json") }, () => {
    assert.throws(
      () => detectCliPath(),
      (error: unknown) => error instanceof CliError && error.code === "CLI_PATH_INVALID",
    );
  });
});

test("CLI 路径校验：目录不算有效 exe（LCEDA_CLI 与已记住的配置都拒绝目录）", async () => {
  const root = mkdtempSync(join(tmpdir(), "jlc-detect-dir-"));
  const dirAsExe = join(root, "lceda-pro.exe");
  mkdirSync(dirAsExe, { recursive: true });
  const configPath = join(root, "config.json");
  writeFileSync(configPath, JSON.stringify({ lcedaCli: dirAsExe }), "utf8");
  try {
    await withEnv({ LCEDA_CLI: dirAsExe, JLC_EDA_GUARD_CONFIG: configPath }, () => {
      assert.equal(readStoredCliPath(), null);
      assert.throws(
        () => detectCliPath(),
        (error: unknown) => error instanceof CliError && error.code === "CLI_PATH_INVALID",
      );
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ensureCliPath：有效 LCEDA_CLI 直接返回，不进入交互提问", async () => {
  const root = mkdtempSync(join(tmpdir(), "jlc-detect-ensure-"));
  const exe = join(root, "lceda-pro.exe");
  writeFileSync(exe, "", "utf8");
  try {
    await withEnv({ LCEDA_CLI: exe, JLC_EDA_GUARD_CONFIG: join(root, "config.json") }, async () => {
      assert.equal(await ensureCliPath(), exe);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("commonCliCandidates：包含 PATH 目录下的 lceda-pro 候选", () => {
  const fakePath = join(tmpdir(), "jlc-fake-bin");
  const env = { PATH: fakePath, Path: fakePath } as NodeJS.ProcessEnv;
  const candidates = commonCliCandidates(env);
  const nativeName = process.platform === "win32" ? "lceda-pro.exe" : "lceda-pro";
  assert.ok(candidates.includes(join(fakePath, nativeName)));
  assert.ok(candidates.includes(join(fakePath, "lceda-pro.exe")));
});
