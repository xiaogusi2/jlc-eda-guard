# 2–3 分钟演示分镜脚本（录屏用）

> 总时长约 2 分 40 秒。建议分辨率 1920×1080，字号放大；终端用 PowerShell 7，提前 `cd` 到仓库根目录并完成 `npm install`。
> 现场若 EDA 启动慢，可先打开预生成报告兜底：`data/tmp/copilot/示例工程_快速入门-2026-12-15T11-06-34-639Z/report.html`。

## 0. 开场痛点（0:00–0:20，屏幕：PPT/标题页或 README 顶部）

- 台词：“画完原理图到打板之间，最怕三类问题：Type-C CC 下拉漏了、I2C 没上拉、PCB 去耦电容离得太远。DRC 只报英文规则名，BOM 里一堆扩展库每个还要收换料费，想改又不敢动原工程。”
- 一句话定位：“**jlc-eda-guard：嘉立创 EDA `.eprj3` 的确定性审图排雷 + 可预览可回滚的 ECO 修复 + 立创基础库 BOM 降本，CLI / MCP / Skill 三合一。**”

## 1. 环境与自检（0:20–0:35，屏幕：终端）

```powershell
npm run typecheck
npm test
```

- 台词：“确定性核心不依赖大模型，100 个单元测试覆盖 ProjectIR 后置计算与 DRC 跨页去重、6 条规则及 CC/I2C 边界、BOM 字典与换料费估算、安全护栏、快照范围与指纹缓存、ZIP 解包与 AI 降级、MCP 写入门禁、CLI 路径自动探测，离线全绿。”

## 2. 只读体检 + 问题定位（0:35–1:10，屏幕：终端 + 打开 report/对比）

```powershell
# 终端 1：对协议规则测试工程做一次完整体检（配置了 4 个典型缺陷）
npm run inspect -- --project "_test/protocol-fixture/示例工程_快速入门.eprj3" --no-cache
```

- 屏幕展示终端输出的 JSON 摘要（verdict=fail、errors=4、warnings=7、6 条规则逐条计数）。
- 打开生成的 Markdown 或直接切到下一步的 HTML 报告，逐个点出：
  1. `CC_PULLDOWN`：`J1 CC2 未连接`（缺 5.1kΩ 下拉）；
  2. `I2C_PULLUP`：`I2C_SDA 网络无上拉`；
  3. `UART_CROSSOVER`：`UART_TX` 上 `U11.2 TXD` 与 `U12.6 TXD` 同向相连（提示先查交叉）；
  4. `SINGLE_ENDED_NET`：`R22` 阻值缺失（`MISSING_VALUE`）→ 连 BOM 审计给出基础库平替建议；
  5. `NATIVE_DRC`：`ATTRMATCHCODE` / `PCB Netlist Error` 关联到具体位号/焊盘/网络/mm 坐标（不是笼统的 `Common: Common`）。
- 台词：“官方 DRC 原样聚合，再叠加 6 条高价值确定性规则；每条问题都带位号、网络、坐标和中文排障建议。”

## 3. 修复前 vs 修复后：预览 → 真实修复 → 复检（1:10–2:20，屏幕：终端 + EDA + report.html）

```powershell
# 终端 1（左）：先 dry-run 看结构化变更清单，不写工程
npm run copilot -- --project "_test/protocol-fixture/示例工程_快速入门.eprj3" --desc "为什么过不了？CC 和 I2C 能自动修吗？" --dry-run

# 终端 2（右）：确认后真实修复（自动备份 + 修改前后截图 + 官方 API 改原理图 + 复检 + 对比 + HTML）
npm run copilot -- --project "_test/protocol-fixture/示例工程_快速入门.eprj3" --desc "自动修复安全项" --apply --yes --no-cache
```

- 左右分屏：左边 dry-run 的 4 条补丁清单（`set-value R22 4.7k`、`set-lcsc R21 → C25905`、`add-cc-pulldown J1.CC2`、`add-i2c-pullup I2C_SDA`）；右边 `--apply --yes` 逐步日志：备份整目录 → 改前截图 → 执行补丁（真实调用 `lceda-pro` + `SCH_SourcePrimitiveComponent.add` / `sch_SourcePrimitiveWire.add` / `addNetFlag`）→ 改后截图 → 复检。
- 终端关键数字：`错误 4 → 2，警告 7 → 4`；4/4 补丁成功；剩余 `UART_CROSSOVER`（需人工决定改哪端）与 PCB `Netlist Error`（PCB 原本不一致，按护栏拒绝强行 `importChanges`，标注待手动同步）。
- 切到 EDA 窗口（如果现场有画面）：展示修复后原理图，新增的 CC 下拉电阻、I2C 上拉电阻与连线都放在右侧空白区，不压原教程文字、二维码和图框。
- 切到 `report.html`（打开交付目录 `data/tmp/copilot/<工程名>-<时间戳>/report.html`），按 10 秒节奏点过：
  - **结论卡片**：修复前/后 verdict、错误/警告数、预计省换料费；
  - **排障结论**：中文根因 + 精准关联的 ECO 补丁（I2C 问题只显示 I2C 补丁，不再混入 CC 下拉）+ 自动修复项不再出现“请人工决定是否改板”；
  - **官方 DRC 中文建议**：`ATTRMATCHCODE` / `CHECKFLOATPIN` / `SHOWDANDLING` / `PCB Netlist Error` 分规则建议；
  - **逐规则对比表 + BOM 降本明细**（缺编号/缺值/扩展库/平替后预计省 ¥3.00 换料费，注明估算口径）；
  - **ECO 修改清单（Diff）与结果**；
  - **前后截图**（内嵌 base64，自包含单文件）；
  - **安全修改护栏（不可动项）** 与 **备份/回滚命令**。

## 4. Benchmark + 多入口 + 安全护栏（2:20–2:45，屏幕：终端 + docs/benchmark.md + docs/compat.md）

```powershell
# 批量体检/审计/dry-run（_test/real-boards 下 9 个工程：7 个真实开源板 + 2 个官方样本/故障变体）
npm run benchmark
# MCP：stdio JSON-RPC 服务（客户端配置见 README）
npm run mcp
```

- 台词：“批量 benchmark 9 个工程（7 块真实开源板）271.3 秒全跑完，自动生成 `docs/benchmark.md` 量化表：合计 1032 器件 / 1089 网络、33 个错误 / 94 个警告 / 2 个提示 / 361 条可执行 ECO、预计省 ¥204.00；STM32H743IIT6开发板 243 器件 / 32 图页 / 99 条可执行 ECO，stm32h563_controller 382 器件 / 183 条可执行 ECO，立创·梁山派开发板命中 46 条可执行 ECO、预计省 ¥30.00，stm32fc6r8 命中 29 条基础库平替省 ¥24.00，多路电源板 0 错 2 警显示‘⚠️ 有警告（建议核对）’。v1.0.0 修正了三类规则误报：`+3.3V` 等电源写法识别、PD 芯片内置 Rd 下拉的 CC 网络降级为提示、屏幕接口 I2C 总线降级为警告；官方 DRC 原生报错仍然如实保留。去耦警告按 IC + 电源网络聚合，基础库字典扩充到 218 条且全部经官方接口核验。同一个核心同时暴露 CLI、6 个 MCP 工具和 `SKILL.md` 技能。”
- 展示 `README.md` 的「安全修改护栏（不可动项）」表：修改前整目录快照、样本只读、PCB 不一致不强行同步、不触碰 `origin:user` 会话、仅操作已校验对象 ID——代码与报告同源。
- 展示 `docs/compat.md`：多模型矩阵由 `npm run ai:matrix` 一键生成；当前环境没有真实密钥，**只记录真实跑过的模型**，本地 mock 自测已明确标注，不把未实测型号写成通过。
- 收尾台词：“一句话：先体检、再算账、可预览、能回滚、修完自动复检。Official API 真改板，所有边界写在 README 的 known-limits 里。”

## 备用镜头（如时间富余 / 评委追问）

- **MCP 调用**：向 `src/mcp/server.ts` 发送 `initialize` → `tools/list`（6 个工具）→ `tools/call audit_bom`，返回 JSON 含换料费估算与建议。
- **完整对比数据**：`docs/benchmark.md` 表格与每个工程的报告命令。
- **回滚演示**：按 `report.html`「备份、同步与回滚」里的 PowerShell 命令，用 `data/backups/<快照目录>` 覆盖工程目录，再跑 `inspect` 验证回到修复前。
- **样本对照**：`_test/demo/示例工程_快速入门.eprj3`（1 错 8 警）与 `_test/demo-faulty/示例工程_故障样本.eprj3`（5 错 11 警）说明注入故障被精准检出。

## 录制前检查清单

- [ ] `npm test` 全绿（100/100）
- [ ] `_test/protocol-fixture/示例工程_快速入门.eprj3` 处于修复前状态（4 错 / 7 警）；若不是，从备份恢复再录
- [ ] EDA 未打开占用该工程；`lceda-pro` CLI 可用（工具会自动探测；若未找到会提示输入一次路径并记住，也可设置 `LCEDA_CLI`）
- [ ] 终端宽度 ≥ 120 列，中文不乱码（UTF-8）
- [ ] 提前 `npm run build-protocol-fixture` 也可（会重建协议测试工程），但会覆盖该副本；录屏前做一次即可
- [ ] 浏览器缩放 100%，提前关掉无关标签页，避免暴露 API Key（`.env` 不打开）
