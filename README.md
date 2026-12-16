# jlc-eda-guard — 嘉立创 EDA 专业版 `.eprj3` 审图排雷 + ECO 自动修复 + BOM 基础库降本

> 单一核心工具：**先体检、再算账、再修复、再复检**。确定性核心不依赖大模型；可选接入任意 OpenAI 兼容模型做语义审图与视觉复核（无 Key 自动纯本地降级）。
> 所有 EDA 读写都走官方 `lceda-pro` CLI + 编辑器内官方 API（`SCH_Source*` / `pcb_Drc` / `sch_Drc` / `sch_ManufactureData` 等），**不猜 API、不直接伪造 `.eprj3` 二进制**。

![协议测试工程版面（右侧空白区，ECO 自动避让文字/器件/二维码/图框）](docs/screenshots/protocol-fixture.png)

## 仓库内容

- **主体：TypeScript 版 `jlc-eda-guard`** —— `src/`、`scripts/`、`tests/`、`docs/`、`data/jlc-basic-parts.json`。本文档其余部分均介绍它。
- [`examples/type-c-555-breathing-light/`](examples/type-c-555-breathing-light/)：一份完整的硬件设计示例（Type-C 充电 + 单节锂电 + 555 呼吸灯），含设计方案、BOM、逐脚网表、系统框图与绘图脚本。
- [`tools/eprj_doctor/`](tools/eprj_doctor/)：早期单文件 Python 版 `.eprj3` 体检 / ECO / BOM 工具（零第三方依赖，可选调用官方 CLI 校验），与 TS 版相互独立。

> 本地测试样本 `_test/`（约 200MB 的示例 / 开源板工程副本）与运行产物 `data/tmp/`、`data/backups/`、`data/ai-matrix/` 不随仓库发布，准备方式见 [`_test/README.md`](_test/README.md)。`npm test` 不依赖样本工程。

## 新手快速开始（3 分钟）

> 仓库**不包含示例工程文件**，下面的命令都用**你自己的本地 `.eprj3` 工程**。想先拿官方示例练手，按 [`_test/README.md`](_test/README.md) 准备一份即可。

### 0. 准备环境

| 需要 | 说明 |
| --- | --- |
| Windows 10/11 + Node.js ≥ 20 | 在终端执行 `node -v` 确认版本；没有则到 https://nodejs.org 安装 LTS 版 |
| 嘉立创 EDA 专业版 v4.1.70+ | 到官网下载安装；本工具通过它的 `lceda-pro` CLI 读写工程 |
| 一个本地 `.eprj3` 工程 | 在 EDA 中打开/导出工程到本地，记下工程文件夹里 `.eprj3` 文件的完整路径 |

设置 `lceda-pro` CLI 的路径（若不在默认位置 `E:/CloudDownloads/lceda-pro/lceda-pro.exe`，必须设置）。推荐加到**系统环境变量**，或在当前 PowerShell 窗口里临时设置（关闭窗口后失效）：

```powershell
# 把路径换成你电脑上 lceda-pro.exe 的实际位置
$env:LCEDA_CLI = "C:\Program Files\JLCEDA Pro\lceda-pro.exe"
```

> 注意：`.env` 文件只会被 `copilot`、`mcp`、`ai:matrix` 自动加载；`probe` / `inspect` / `eco` 读取的是环境变量 `LCEDA_CLI`，请用系统环境变量或上面的 PowerShell 命令设置。

### 1. 获取代码并安装依赖（不需要 EDA，先跑通）

```powershell
git clone https://github.com/xiaogusi2/jlc-eda-guard.git
cd jlc-eda-guard
npm install
npm run typecheck
npm test          # 全部单元测试，预期全绿；纯离线，不需要 EDA
```

### 2. 连通检查

```powershell
npm run probe -- --project "C:\path\to\你的工程.eprj3"
```

看到输出 JSON 中 `"ok": true`，并且能读到工程名和器件数，说明 EDA CLI 已连通。

### 3. 只读体检（不修改工程）

```powershell
npm run inspect -- --project "C:\path\to\你的工程.eprj3"
# 报告输出到 data/tmp/reports/<工程名>-<时间戳>.json / .md
```

### 4. 预览并执行修复（先看清单，再动手）

```powershell
# 先 dry-run：只输出变更清单，不写工程
npm run copilot -- --project "C:\path\to\你的工程.eprj3" --desc "帮我看看有什么问题" --dry-run

# 确认清单没问题后再 apply；执行前自动备份到 data/backups/
npm run copilot -- --project "C:\path\to\你的工程.eprj3" --desc "自动修复安全项" --apply --yes
# 交付目录 data/tmp/copilot/<工程名>-<时间戳>/：report.html / result.json / compare.md / plan.json / before.json / after.json / report-before.md / report-after.md
```

> **安全提示**：第一次使用建议先把工程文件夹复制一份再试。`--apply` 只有在加 `--yes` 或交互确认后才会写入工程，并且修改前会把整个工程目录备份到 `data/backups/`（`.eprj3` 是目录，不能只备份单个文件）。

### 常见问题

- **提示找不到 `lceda-pro.exe`**：`E:/CloudDownloads/lceda-pro/lceda-pro.exe` 只是作者机器的默认路径，请设置环境变量 `LCEDA_CLI` 指向你电脑上的实际位置。
- **`spawn ... ENOENT` 或 CLI 无法运行**：确认已安装嘉立创 EDA 专业版；路径含空格时用双引号包住。
- **`--project` 路径报错**：要指向**本地的 `.eprj3` 文件**（工程文件夹里与工程同名的文件），不能是在线工程链接；路径含中文或空格时用双引号。
- **没有配置 AI Key 能用吗**：能。默认是纯本地确定性模式；AI 是可选增强，配置方法见 `.env.example`。
- **`benchmark`、`fixtures:inject` 等命令跑不了**：这些是维护者用的批量/样本命令，需要本地 `_test/` 样本，仓库未发布，见 [`_test/README.md`](_test/README.md)。日常使用 `inspect` / `copilot` / `eco` 不需要它们。

### 常用命令速查

| 命令 | 作用 |
| --- | --- |
| `npm run probe -- --project <...>` | 官方 CLI 连通探针（打开工程、读工程名/器件数，JSON 输出） |
| `npm run inspect -- --project <...> [--json] [--md] [--out-dir dir] [--no-cache]` | 体检：ProjectIR + 6 规则 + BOM + 官方 DRC → JSON + Markdown |
| `npm run eco -- --project <...> --dry-run [--only-bom]` | ECO 变更清单预览（不写工程） |
| `npm run eco -- --project <...> --apply [--only-bom]` | 备份/截图/执行补丁/复检/对比 |
| `npm run copilot -- --project <...> [--desc 问题] [--dry-run|--apply [--yes]] [--interactive] [--no-ai] [--no-vision] [--out-dir dir] [--no-cache]` | 统一入口：排障结论 + 计划 + 修复 + 对比 + `report.html` |
| `npm run copilot -- --project <...> --ai-check --no-cache` | 真实 AI 联调（只读）：语义审图 + 截图视觉复核，生成 `ai-review.json` / `ai-vision.json` |
| `npm run ai:matrix -- --label <模型标签>` | 一键验证并归档单个/多个模型结果，重建 `docs/compat.md` |
| `npm run benchmark` | 批量体检本地 `_test/real-boards/`，生成 `docs/benchmark.md`（需自行准备样本） |
| `npm run mcp` | 启动 stdio MCP 服务 |
| `npm run fixtures:inject` | 在原样本副本上注入故障生成 `_test/demo-faulty/`（不动原样本，需自行准备 `_test/` 样本） |

## 核心卖点

| 卖点 | 证明（本仓库内可复现） |
| --- | --- |
| **真官方 API 修改 + 自动复检闭环** | `add-cc-pulldown` / `add-i2c-pullup` 通过官方 Source API 增器件、布 Manhattan 线、放 GND/VCC 网络符号、自动在空白区避让摆放；`--apply` 后自动备份整目录 → 改前 PNG → 补丁 → 改后 PNG → 重跑 `sch_Drc` + `pcb_Drc` + 6 条规则 → 前后对比报告 + 自包含 `report.html`。协议测试工程实测：错误 4 → 2，警告 7 → 4，4/4 补丁成功（CC 下拉 + I2C 上拉 + 补值 + 立创编号平替）。 |
| **BOM 立创基础库降本（带估算口径）** | 46 条常用基础库字典 `data/jlc-basic-parts.json`（0402/0603/0805 阻容、LED、稳压、二极管；含立创编号、封装、电气规格、是否基础库、参考单价）；全部 46/46 已通过官方客户端 `LIB_Device.getByLcscIds` 逐颗核验（`verified=true`，`npm run dict:verify` 可复现）。按「同类型 + 同封装 + 电气规格兼容」才推荐平替；抓缺编号 / 缺参数值 / 扩展库；换料费按「唯一扩展物料 ¥3/单」估算（写进报告，不冒称官方报价）。 |
| **CLI + MCP + Skill 三合一，同一套底层** | `npm run copilot`（中文问题 → 结论 + 计划 + 报告）、`npm run inspect` / `eco`（体检/预览/执行）、`npm run mcp`（6 个业务工具，stdio JSON-RPC）、根目录 `SKILL.md`（宿主技能挂载）。三者共用 `src/core/pipeline.ts`、`src/rules/`、`src/bom/`、`src/eco/`、`src/agent/`，无重复实现。 |
| **显性安全护栏（代码与报告同源）** | 5 条不可动项定义在 `src/core/constraints.ts`，执行前校验 + 报告/HTML 同源展示（见下表）。校验失败发生在快照与任何写入之前。 |
| **确定性单元测试 + 批量 Benchmark** | `npm test`：29 个 `node --test` 用例（IR 后置计算 / 6 条规则 / BOM 字典与估算 / 约束护栏 / 快照 / 结论分级），约 0.4 s；`npm run benchmark` 批量体检 + BOM + dry-run，自动生成 `docs/benchmark.md`（8 个工程含 4 个真实开源板，共 215.6 s）。 |
| **可选 AI（诚实边界）** | 语义审图、Tool Calling、视觉复核；本地 mock 端到端自测通过，真实模型多模型矩阵见 `docs/compat.md`（当前环境未配置真实密钥，未伪造通过记录）。 |

## 架构（同一套底层，三个入口）

```text
                ┌──────────────────── 入口层 ────────────────────┐
                │ src/cli/copilot.ts (中文问题/一键修复/交互)   │
                │ src/cli/inspect.ts · eco.ts                   │
                │ src/mcp/server.ts (stdio MCP, 6 工具)         │
                │ SKILL.md (宿主技能挂载)                       │
                └───────────────────────┬───────────────────────┘
                                        │
                    src/core/pipeline.ts (inspectProject: 会话/提取/规则/BOM)
                                        │
     ┌──────────────┬───────────────────┼───────────────────┬────────────────┐
     ▼              ▼                   ▼                   ▼                ▼
 src/eprj3/    src/rules/ (6)       src/bom/            src/eco/         src/agent/
 ir-extractor  确定性规则引擎        dictionary + audit  planner/scripts  explain(无Key兜底)
 types          + native DRC 聚合    + 换料费估算         apply/layout/zip  ai/llm (可选AI)
     │
     ▼
 src/eda-bridge/client.ts  LcedaClient（env LCEDA_CLI → spawn 管道 + --code-file）
     │   open(--headless true) → waitForReady 轮询 → invoke → finally close --destroy
     ▼
  lceda-pro CLI（本机实测 E:/CloudDownloads/lceda-pro/lceda-pro.exe，可用 LCEDA_CLI 覆盖）
```

- **ProjectIR**（`src/eprj3/`）：官方网表 + BOM CSV + 画布遍历 + 官方 `sch_Drc` / `pcb_Drc`（含 PCB No Connection 焊盘/网络/mm 坐标定位）+ PCB 焊盘坐标（mil→mm），单会话一次提取并缓存到 `data/tmp/ir-cache/`。
- **6 条确定性规则**：CC1/CC2 独立 5.1kΩ 下拉（±15%，共用/短接都报错）、I2C SDA/SCL 上拉、UART TX-TX 同向交叉、单端网络 + 阻容缺值、IC 电源引脚最近去耦电容 > 8mm、官方 DRC 分级聚合（`ATTRMATCHCODE` / `CHECKFLOATPIN` / `SHOWDANDLING` / `PCB Netlist Error` 分别给出中文排障建议）。
- **ECO**：`set-value`（补阻容参数值）、`set-lcsc`（批量写立创基础库编号，消除 `ATTRMATCHCODE`）、`add-cc-pulldown`、`add-i2c-pullup`；`--dry-run` 出 JSON 变更清单，`--apply` 才执行。
- **报告**：JSON + Markdown + 自包含单文件 `report.html`（内嵌前后截图 base64，无外部 CDN；多图页自动解包 ZIP 并展示全部页面）。

## 安全修改护栏（不可动项）

定义在 `src/core/constraints.ts`，BOM/ECO 执行前强制校验；报告 Markdown 与 `report.html` 的「安全修改护栏」章节直接引用同一份定义（不是纸面声明）：

| # | 护栏 | 具体行为 |
| --- | --- | --- |
| 1 | 修改前整目录快照 | 每次 `--apply` 前把 `.eprj3` 所在整个目录复制到 `data/backups/` 并导出改前 PNG（`.eprj3` 是目录清单，不能只备份单文件） |
| 2 | 样本工程只读 | `_test/demo` 等原始样本保持只读；故障注入、修复只在副本上进行，用备份目录覆盖即可回滚 |
| 3 | PCB 不一致不强行同步 | 修复前官方 PCB DRC 存在 `Netlist Error` / `Import Changes` 时拒绝自动 `importChanges`，仅在报告标注“待手动更新 PCB” |
| 4 | 不触碰用户会话 | 只关闭本进程 `open` 登记的 session（`origin:user` 一律拒绝，即使登记表里出现也拒绝） |
| 5 | 仅操作已校验对象 | 补丁类型白名单、参数在 apply 前校验，目标位号/网络必须存在于当前 ProjectIR；校验失败发生在快照与任何写入之前，未知补丁类型直接拒绝 |

## 实测数据（本机真实输出）

### 单元测试

```text
npm test  → tests 29 · pass 29 · fail 0 · duration ~0.39 s
（覆盖 ProjectIR 后置计算与官方原理图 DRC 跨页去重、6 条规则、BOM 字典匹配与价格/换料费估算、constraints 安全护栏、快照复制、结论分级）
```

### 批量 Benchmark（`docs/benchmark.md`，2026-12-15）

| 工程 | 器件数 | 网络数 | 图页 | 错误 | 警告 | 可执行 ECO | 预计省换料费 | 耗时 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **立创·梁山派开发板**（真实开源板，2 图页） | 85 | 133 | 2 | 18 | 8 | 46 | **¥27.00** | 30.2 s |
| **GD32E230_copy+(1)_copy_copy**（真实开源板，2 图页） | 65 | 70 | 2 | 9 | 18 | 1 | ¥3.00 | 36.5 s |
| **stm32fc6r8_copy**（真实开源板） | 58 | 70 | 1 | 1 | 6 | 24 | **¥15.00** | 27.2 s |
| **多路直流稳压电源板-V1.0.0-20261122_copy_copy**（真实开源板，0 错误） | 35 | 15 | 1 | 0 | 2 | 2 | ¥3.00 | 22.8 s |
| `protocol-fixture/示例工程_快速入门.eprj3` | 6 | 6 | 1 | 4 | 7 | 4 | ¥3.00 | 23.0 s |
| `demo/示例工程_快速入门.eprj3` | 33 | 16 | 1 | 1 | 8 | 0 | ¥0.00 | 20.8 s |
| `demo-faulty/示例工程_故障样本.eprj3` | 32 | 16 | 1 | 5 | 11 | 1 | ¥0.00 | 29.3 s |
| `multipage/示例工程_快速入门.eprj3`（多图页） | 33 | 16 | 2 | 1 | 8 | 0 | ¥0.00 | 25.8 s |

- 合计 8 个工程（含 4 个真实开源板）215.6 s，总规模 347 器件 / 342 网络 / 367 个 PCB 器件，共 39 错误 / 68 警告 / 78 个可执行 ECO 补丁、预计省换料费 **¥51.00**；口径与限制见 `docs/benchmark.md` 文末。真实板亮点：**立创·梁山派开发板**（85 器件 / 133 网络 / 2 图页）命中 46 个可执行 ECO 补丁（`set-lcsc` / `add-i2c-pullup`）、预计省换料费 **¥27.00** 为全场最高；`stm32fc6r8` 命中 24 个基础库平替、预计省换料费 **¥15.00**；多路电源板 **0 错误 / 2 警告**，结论显示为 **⚠️ 有警告（建议核对）**（只有 error>0 才显示 ❌ 不通过）；GD32E230 与梁山派均为 2 图页实测对象。
- 结论分级：`pass` → ✅ 通过，`warn`（error=0 且 warning>0）→ ⚠️ 有警告（建议核对），`fail`（error>0）→ ❌ 不通过；Markdown / HTML / 对比报告 / benchmark 表共用 `src/report/labels.ts`。
- GD32E230 的 9 错误 / 18 警告经核查为原开源工程自身问题（SIM电源仿真 页 8 个仿真器件 `V1/V2/G1/R101/R102/C101/C102/C103` 的官方 DRC `MISSFOOTPRINT` + PCB 原有 `Netlist Error`；警告为 6 条去耦距离 + 10 条 `OBJECTOUTSIDESHEET` + 2 条 `ONENETNAME`），不是规则误报；同时修复了官方原理图 DRC 跨页重复统计与图页归属（现按 `primitives.sheet` 归页并去重，GD32E230 由 17 错 / 30 警修正为 9 错 / 18 警）。
- 多图页 ZIP 兼容自测：2 图页工程 `getPngFile` 返回 ZIP → 自动解出 2 张页面 PNG（`<name>-pages/`）、封面取第一页、原包重命名 `.zip`，`report.html` 正常内嵌。
- 协议测试工程 ECO（最终版）：修复前 4 错 / 7 警 → 4/4 补丁成功 → 2 错 / 4 警；剩余为 `UART_CROSSOVER`（TX-TX，需人工决定改哪端）与 PCB Netlist Error（PCB 原本与原理图不一致，按护栏拒绝强行同步）。
  - 交付：`data/tmp/copilot/示例工程_快速入门-2026-12-15T11-06-34-639Z/report.html`（约 1.6 MB，内嵌前后截图，含 AI/视觉板块占位与安全护栏章节）；截图 `data/tmp/eco/示例工程_快速入门/{before,after}.png`；备份 `data/backups/示例工程_快速入门-2026-12-15T11-06-34-...`。

### 多模型 AI 验证

- `docs/compat.md` 由 `scripts/ai-matrix.ts` 生成，只登记真实跑过的模型。
- 当前环境未配置任何真实 `AI_API_KEY`，**真实模型兼容性未实测**；已用本地 OpenAI 兼容 mock 完成端到端自测（语义审图 + 视觉复核 + `report.html` 渲染，33.7 s，记录中明确标注“本地 mock，非真实模型”）。
- 填好 `.env`（参考 `.env.example`）后一条命令即可补测并归档：`npm run ai:matrix -- --label "deepseek-chat"`。

## CLI / MCP / SKILL 用法

### MCP（stdio，按行 JSON-RPC）

```json
{
  "mcpServers": {
    "jlc-eda-guard": {
      "command": "npx",
      "args": ["tsx", "src/mcp/server.ts"],
      "cwd": "C:\\path\\to\\jlc-eda-guard"
    }
  }
}
```

工具：`inspect_project`、`run_rules`、`audit_bom`、`plan_eco`、`apply_eco`（必须 `confirm: true`）、`explain_project`。全部复用同一套底层；`apply_eco` 同样受护栏约束并产出交付目录。

### SKILL

根目录 `SKILL.md` 可直接被宿主技能系统挂载（description 含触发词，如“审图/体检/DRC/ECO/自动修复/BOM 降本/立创基础库平替”），内含完整命令、输出目录、MCP 配置、限制说明。

### 可选 AI（OpenAI 兼容）

```powershell
Copy-Item .env.example .env   # 填 AI_BASE_URL / AI_API_KEY / AI_MODEL（也支持 shell 环境变量，不覆盖已有值）
npm run copilot -- --project "C:\path\to\你的工程.eprj3" --desc "帮我体检并修复安全问题" --apply --yes
```

配置后自动启用：① 深度语义审图（`ai-review.json`）；② `--interactive` 下 Tool Calling 驱动 `inspect_project → audit_bom → plan_eco → apply_eco → 复检`；③ `--apply` 后把 `after.png` 交视觉模型做版面复核（`ai-vision.json`，模型不支持图片自动降级并在报告说明）。任一失败都不阻断确定性流程。`--no-ai` / `--no-vision` 可关闭。

## 目录结构

```text
src/
  cli/            copilot.ts(统一入口) inspect.ts eco.ts inject-faults.ts
  core/           pipeline.ts constraints.ts(安全护栏)
  eda-bridge/     client.ts(LcedaClient) cli.ts(CLI spawn) probe.ts
  eprj3/          ir-extractor.ts extract-script.ts types.ts
  rules/          6 条规则 + index.ts(引擎) + util.ts + types.ts + native-drc.ts
  bom/            dictionary.ts audit.ts
  eco/            planner.ts scripts.ts apply.ts layout.ts zip.ts types.ts
  agent/          explain.ts(确定性排障) ai.ts llm.ts dotenv.ts
  report/         markdown.ts compare.ts html.ts
  mcp/            server.ts
scripts/          benchmark.ts build-protocol-fixture.ts ai-matrix.ts mock-ai-server.ts + 探针脚本
tests/            helpers.ts ir-postcompute.test.ts rules.test.ts bom.test.ts constraints.test.ts
data/             jlc-basic-parts.json(基础库字典) ai-models.example.json
docs/             benchmark.md compat.md phase0-baseline.md demo-script.md screenshots/
examples/         type-c-555-breathing-light/ 硬件设计示例（方案/BOM/网表/框图/绘图脚本）
tools/eprj_doctor/  单文件 Python 版 .eprj3 体检/ECO/BOM 工具 + 使用说明
_test/            本地样本工程（不入库，见 _test/README.md；demo/ protocol-fixture/ demo-faulty/ real-boards/ multipage 等）
SKILL.md  README.md  .env.example  package.json  tsconfig.json
```

## 开发与测试

```powershell
npm run build              # tsc → dist/
npm run typecheck          # src 类型检查
npm run typecheck:tests    # tests 类型检查（tests/tsconfig.json）
npm test                   # node --import tsx --test tests/*.test.ts
npm run benchmark          # 批量真实/样本工程 benchmark → docs/benchmark.md
```

## 已知限制（诚实边界）

1. **真实开源工程 benchmark 基线已建立（4 个真实板）**：立创·梁山派开发板（85 器件 / 133 网络 / 2 图页 / 18 错 8 警 / 46 个可执行 ECO、预计省 ¥27.00）、`stm32fc6r8`（58 器件 / 1 错 6 警 / 24 个基础库平替、预计省 ¥15.00）、多路直流稳压电源板（35 器件 / **0 错 2 警**、显示“⚠️ 有警告（建议核对）”）、GD32E230（65 器件 / 2 图页 / 9 错 18 警）。GD32E230 的 8 个 `MISSFOOTPRINT` 集中在 SIM电源仿真 页（仿真器件 V1/V2/G1/R101/R102/C101/C102/C103 无封装/无立创编号，属原工程自身问题），另有 PCB 原生 `Netlist Error`（原工程网表不一致）；不是规则误报。注意：`benchmark.ts` 只读体检，不修改任何工程；真实复杂工程仍可能含更多官方 DRC 与网表差异，需要人工复核。
2. **真实多模型 AI 矩阵未实测**：当前环境无 `AI_API_KEY`，仅本地 mock 验证链路；`docs/compat.md` 已列建议补测清单一律标“待实测”。交互式 Tool Calling 不在一键矩阵覆盖内，需手工运行 `--interactive`。
3. **规则是确定性启发式，不是完备验证**：CC 阻值容差 ±15%；去耦距离阈值 8 mm；I2C/UART 按网络名与引脚名命名识别；未知命名不报（避免误报），因此可能漏报或需人工复核。
4. **ECO 只改原理图**：PCB 仅在修复前本就与原理图一致时通过官方 `importChanges` 同步；原本不一致时按护栏跳过并提示在 EDA 内手动更新。PCB 源编辑 API 在官方定义里仍是 alpha，不做 PCB 自动重排/布线。
5. **BOM 字典 46 条已官方核验，但价格仍是估算**：编号 / 封装 / 电气规格 / 是否基础库通过 `LIB_Device.getByLcscIds` 核验（`verified=true`）；接口不返回价格，字典价格为千片参考价；非 R/C 平替依赖型号/别名命中；换料费 ¥3/颗唯一扩展物料/单只是估算口径，不代表立创官方报价。
6. **仅支持本地 `.eprj3`**：在线工程 URL 会被拒绝（请先在 EDA 下载到本地）；`.eprj3` 是目录清单，备份/移动需整目录。
7. **运行依赖本机 EDA 安装**：读写工程必须经过本机 `lceda-pro` CLI；纯规则/BOM/测试不依赖 EDA（`npm test` 秒级离线通过）。
8. **多图页截图封面取第一页**：全部图页会解包到 `<name>-pages/` 并在报告中展示；PDF/Gerber 等制造数据导出不在当前闭环。
