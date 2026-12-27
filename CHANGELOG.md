# Changelog

## v0.1.1（2026-12-27）

基础稳定性修复（commit `96da656`），不改变核心规则逻辑：

- 字典默认路径改为基于 `import.meta.url` 定位 `data/jlc-basic-parts.json`，不再依赖 `process.cwd()`，补充临时目录调用测试。
- CLI 路径校验统一使用 `isExistingFile()`（`statSync(p).isFile()`），拒绝把目录当作 exe 记住或使用。
- `scripts/one-click-check.ps1` 在 Release（`dist/` 已编译）模式下失败提示改为 `node dist\cli\inspect.js --project <工程>`。
- `isPublicDirectory()` 增加目标目录自身盘符根检查，覆盖 `D:\`、`E:\` 等非系统盘根目录。
- `npm run release:pack` 默认每次打包前执行 `npm run build`（仅显式 `--skip-build` 跳过），避免打进旧 `dist/`。
- `SKILL.md` 的 `probe` 示例补上 `--project`；`eco --apply` 增加与 `copilot` 一致的确认门禁（交互输入 y 或 `--yes`，非交互环境未加 `--yes` 拒绝执行），同步 README 说明。
- 离线单元测试扩充至 93 个，全部通过。

## v0.1.0（2026-12-27）

首个公开版本：嘉立创 EDA 专业版 `.eprj3` 审图排雷 + ECO 修复 + BOM 降本。

### 核心能力

- **ProjectIR 提取**：官方网表 + BOM + 画布遍历 + 官方 sch_Drc / pcb_Drc + PCB 焊盘坐标（mil→mm），单会话提取并带工程指纹缓存。
- **6 条确定性规则**：Type-C CC 独立 5.1kΩ 下拉、I2C SDA/SCL 上拉、UART 同向交叉、单端/孤立网络与阻容缺值、IC 去耦电容 >8mm、官方 DRC 分级汇总与中文建议。
- **BOM 审计与基础库平替**：46 条经官方接口核验的立创基础库字典，按封装/电气规格推荐平替，估算 SMT 换料费（参考口径）。
- **可预览、可回滚的 ECO**：整目录标记快照 + 改前/改后 PNG 截图；`--dry-run` 预览；补齐阻容值/立创编号、补 Type-C CC 下拉与 I2C 上拉；修完自动复检并生成前后对比报告与自包含 `report.html`。
- **CLI + MCP + Skill 三合一**：`inspect` / `eco` / `copilot`、stdio MCP 6 个业务工具、根目录 `SKILL.md`，共用同一套底层代码。
- **可选 AI**：OpenAI 兼容接口语义审图、Tool Calling 交互、after.png 视觉复核；未配置或调用失败自动降级为纯本地模式。

### 安全与可靠性

- 安全护栏：公共目录拒绝自动备份、备份范围与预算（`--force-backup` 人工放行）、快照标记与按工程分组保留最近 20 份、PCB 原本不一致时拒绝硬同步、不触碰 `origin:user` 会话、补丁目标与属性键白名单、缺参数值默认只给建议（`--auto-values` 才写入）。
- 校验基于真实 ProjectIR；IR 缓存使用工程目录指纹 + `schemaVersion`，文件变动自动失效。
- MCP `apply_eco` 双闸门：服务端 `JLC_EDA_ALLOW_APPLY=1`（或 `--allow-apply`）+ 客户端 `confirm: true`。
- 多图页截图 ZIP 解包（store/deflate；50MB 上限，拒绝 ZIP64/加密包）。
- `lceda-pro.exe` 自动探测：`LCEDA_CLI` → 已记住路径 → Windows 注册表卸载项 / App Paths → 常见安装目录 / `PATH`；交互终端下可输入一次并记住（`JLC_EDA_GUARD_CONFIG` 可改配置位置）。

### 实测与工具链

- 9 工程批量基准（7 块真实开源板）：合计 1032 器件 / 1089 网络 / 830 PCB 器件、39 错误 / 99 警告 / 2 提示、340 条可执行 ECO、预计省换料费 ¥129，总耗时 254.2 s（`docs/benchmark.md`）。
- 89 个离线单元测试（`node --test`，无需 EDA）。
- Release 压缩包内置 `dist/`，只需 Node.js 20+ 即可双击 `一键体检.cmd` 运行（无需 `npm install`）。

### 已知限制

- 规则为启发式，不是完备形式验证；自动修复只改原理图，PCB 仅在与原理图原本一致时才自动同步（PCB 源编辑 API 官方仍为 alpha）。
- AI 真实多模型矩阵需要自行填入密钥后运行 `npm run ai:matrix`（仓库只公开本地 mock 实测记录）；`--interactive` Tool Calling 需手动验证。
- BOM 价格为参考估算（官方接口不返回价格），下单前请以立创商城实时价为准。
- 仅支持本地 `.eprj3`；不支持在线工程链接、BOM 排版导出、PDF/Gerber 导出、ZIP64/加密 ZIP。
- 备份与完整流程面向 Windows 10/11 验证；其他平台主要保证纯规则/BOM/测试可运行。
