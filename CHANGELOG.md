# Changelog

## 未发布（基于 v1.0.0）

- **去耦警告聚合**（`src/rules/decoupling.ts`）：同一 IC 同一电源网络的多个电源脚不再各报一条，合并为 1 条 `DECOUPLING_DISTANCE` 警告；消息保留引脚清单、最近电容与最远距离，`evidence` 提供完整 pad 级明细。
- **基础库字典扩充到 218 条**（`data/jlc-basic-parts.json`）：覆盖 0402/0603/0805/1206 阻容（值域显著扩展）、常用 MOS/BJT、ESD/TVS、二极管、LED、晶振、磁珠/电感、稳压等；全部经官方客户端 `LIB_Device.getByLcscIds` 逐颗核验 `verified=true`（`scripts/expand-dictionary.ts` 生成、`scripts/verify-dictionary.ts` 复核；大批量查询偶发漏返回时单条重查）。`src/bom/dictionary.ts` 补充 SMD3225/SMD3215/SMD5032/HC-49S、SOD-323/123、SOT-89/223、TO-252 等封装归一化，`src/eprj3/ir-extractor.ts` 将 FB 磁珠归类为 inductor。
- **确定性排障摘要口径**（`src/agent/explain.ts`）：规则问题数与 BOM 单件建议数分开统计，不再把几百条 BOM 单件建议混进“根因/问题共 N 条”；例如输出“相关规则问题 X 条，BOM 单件建议 Y 条，见下方列表”。
- **真实多模态 AI 联调通过**：`qwen3-vl-plus`（阿里云百炼多模态）实测通过语义审图（5 条风险）与视觉复核（5 条版面问题），证据见 `docs/compat.md`；`scripts/ai-matrix.ts` 新增 `--publish` / `--render-only`，可把清理过本机绝对路径的最小证据发布到 `docs/ai-matrix/<label>/`，矩阵中的证据链接改为相对路径。
- **验证**：离线单元测试 100 个全过；9 工程 benchmark 重新生成 `docs/benchmark.md`：271.3 s、33 错误 / 94 警告 / 2 提示 / 361 条可执行 ECO、预计省换料费 ¥204.00（发布时 275.1 s、33 / 121 / 2 / 334 / ¥129；警告 -27 来自去耦聚合，ECO +27 来自字典扩充）。官方 DRC 原生报警仍全部如实保留。README 实测表新增「结论」「自定义规则错」列，预览图更新为当前 `STM32H743IIT6开发板`（0 错误 / 8 警告 / 99 ECO / ¥48.00）。

## v1.0.0（2026-12-27）

首个 1.0 正式版：修正真实开源板压测暴露的 3 类规则误报，重跑 9 工程 benchmark；不隐藏任何真实官方 DRC 报错。

### 规则准确性

- **电源网络识别补全**（`src/rules/util.ts`）：`+3.3V`、`3.3V`、`+1.8V`、`1.8V`、`2.5V`、`+2.5V`、`3.0V`、`1.2V`、`24V`、`+24V`、`48V`、`VDD_1V8`、`VCC_3V3`、`VCC_IN`、`VBUS_OUT` 等写法现在都能识别为电源；`V1`、`5V_FLAG_ERR`、`3V3_EN_MON` 等信号名不会被误判。修复了 STM32H743IIT6 等板上正常接到 `+3.3V` 的 I2C 上拉电阻被误报的问题，也让去耦/单端网络检查覆盖到此前漏检的电源网络（因此警告数上升，属于真实覆盖增加）。
- **CC 内置 Rd / PD 芯片降级**（`src/rules/cc-pulldown.ts`）：CC1/CC2 网络直接连接常见内置下拉 / PD 协议芯片（CH224K/CH224D/CH224Q、FUSB302、STUSB4500、IP2721、LDR6023、TUSB320、HUSB238、SW2303、TPS6598*、TPS25750、CYPD*，按器件 value/name/device 匹配）时，`CC_MISSING_PULLDOWN` 从 error 降级为 info，新 code 为 `CC_PD_IC_INTEGRATED`，提示“可能由 PD 芯片内部集成 Rd 下拉，请对照手册确认”；PD 芯片自身的 CC 引脚不作为 Type-C 连接器参与检查。
- **I2C 屏幕 / 外接模块总线降级**（`src/rules/i2c-pullup.ts`）：网络名含 LCD、OLED、TFT、DISP、DISPLAY、SPI 前缀 / 关键词且未检测到板载上拉时，降级为 warn 并提示“疑似屏幕/外接模块接口，请确认是 SPI 还是由模块侧上拉”；标准 `I2C_SDA`、`I2C1_SCL`、`SCL`、`SDA` 保持严格 error 检查与自动补全。
- **ECO 自动修复收敛**（`src/eco/planner.ts`）：不会为 `CC_PD_IC_INTEGRATED` 提示项或标记 `screenBus=true` 的警告项自动生成 `add-cc-pulldown` / `add-i2c-pullup` 补丁。

### 验证与基准

- 离线单元测试 96 个，全部通过（新增电源正反例、PD 芯片、屏幕总线、planner 不自动补丁等用例）。
- 9 工程批量基准（7 块真实开源板 + 官方示例/故障样本）：合计 1032 器件 / 1089 网络 / 830 PCB 器件、**33 错误 / 121 警告 / 2 提示 / 334 条可执行 ECO、预计省换料费 ¥129.00、总耗时 275.1 s**（`docs/benchmark.md`）。
- 对比 v0.1.0 基准（39 错误 / 99 警告 / 340 ECO、254.2 s）：错误 -6、可执行 ECO -6；警告 +22 来自电源网络识别补全后真实暴露的去耦/单端检查项（其中项目神器 ESP32+STM32+继电器板的去耦距离警告从 8 个增至 28 个，未隐藏）。STM32H743 的 2 个 `+3.3V` 上拉误报 info 归零；stm32h563 的 2 个 CC 误报转为 info、2 个 I2C 误报消除（ECO 176→172）；梁山派 2 个屏幕 I2C 误报从 error 降为 warn（ECO 46→44），剩余 16 个错误全部为官方 DRC 原生报错。

### 诚实边界

- **官方 DRC 原生报警不隐藏**：如梁山派 16 个 `NATIVE_DRC` error、stm32h563 1 个 `NATIVE_DRC` error、项目神器 1 个原有 `NATIVE_DRC` 警告 + 28 个去耦距离警告等，报告如实输出，需结合原理图/PCB 人工复核。
- **AI 真实多模态已联调通过**：v1.0.0 发布时仅完成本地 mock 端到端验证；之后 `qwen3-vl-plus`（阿里云百炼多模态）通过 `npm run ai:matrix` 实测，语义审图与视觉复核均通过（5 条风险 / 5 条版面问题），记录与证据见 `docs/compat.md`；其他模型仍需填入密钥后运行 `npm run ai:matrix` 实测，未测型号不写成通过。
- 电源/CC/I2C 规则仍是启发式检查，不能替代官方 DRC 与人工设计复核。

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
- AI 真实多模型矩阵需要自行填入密钥后运行 `npm run ai:matrix`（v0.1.0 发布时只公开本地 mock 记录；目前 `qwen3-vl-plus` 已实测通过，见 `docs/compat.md`）；`--interactive` Tool Calling 仍需手动验证。
- BOM 价格为参考估算（官方接口不返回价格），下单前请以立创商城实时价为准。
- 仅支持本地 `.eprj3`；不支持在线工程链接、BOM 排版导出、PDF/Gerber 导出、ZIP64/加密 ZIP。
- 备份与完整流程面向 Windows 10/11 验证；其他平台主要保证纯规则/BOM/测试可运行。
