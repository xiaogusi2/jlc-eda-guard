# jlc-eda-guard

一个小工具：帮你看嘉立创 EDA 专业版的 `.eprj3` 工程，找出原理图、PCB 和 BOM 里常见的问题，给你一份修改清单；你确认之后，它可以顺手修掉其中安全的一部分，改完还会再检查一遍。

不配 AI 也能用，核心功能都在本地完成。读写工程走的是嘉立创 EDA 专业版自带的 `lceda-pro` 命令和编辑器接口，不会去改 `.eprj3` 的内部格式。

## 仓库里有什么

- `src/`、`scripts/`、`tests/`、`docs/`：工具本体，TypeScript 写的。
- `_test/` 里的示例工程，以及 `data/tmp/`、`data/backups/` 这些运行产物，都没有放进仓库。`npm test` 不需要它们；想自己准备一份样本，看 [`_test/README.md`](_test/README.md)。

## 快速上手

第一次用，按下面几步走就行。

### 最省事：双击 `一键体检.cmd`

不想记命令的话，直接双击仓库根目录的 `一键体检.cmd`，在弹出的窗口里选中你的 `.eprj3` 文件；也可以把 `.eprj3` 文件拖到 `一键体检.cmd` 上面。它会自动体检，跑完在浏览器里打开 `report.html`，全程只读，不改工程。

第一次运行会自动安装依赖。嘉立创 EDA 的 `lceda-pro.exe` 会自动从环境变量 `LCEDA_CLI`、上次记住的路径、Windows 注册表（卸载项 / App Paths）、常见安装目录和 `PATH` 中查找，一般不用手动配置。自动找不到时，在终端运行命令会提示你输入一次完整路径并记住（配置文件默认在 `%APPDATA%\jlc-eda-guard\config.json`）；也可以在仓库根目录新建 `.env`，写一行 `LCEDA_CLI=你的 lceda-pro.exe 路径` 覆盖。下面几步是给想用命令行或者想折腾的人看的，平时用双击就够了。

### 你需要

- Windows 10/11，Node.js 20 或更新版本（终端里执行 `node -v` 看看；没有的话去 https://nodejs.org 装 LTS 版）
- 嘉立创 EDA 专业版 4.1.70 或更新版本（工具要靠它自带的 `lceda-pro` 命令读写工程）
- 一个放在本地的 `.eprj3` 工程。在线工程链接不行，先在 EDA 里把它保存到本地

工具启动时会按以下顺序自动定位 `lceda-pro.exe`：环境变量 `LCEDA_CLI`（显式设置但路径无效会直接报错，不静默回退）→ 上次记住的路径（可用 `JLC_EDA_GUARD_CONFIG` 指定配置文件；Windows 默认 `%APPDATA%\jlc-eda-guard\config.json`，其他系统默认 `~/.config/jlc-eda-guard/config.json`）→ Windows 注册表卸载项与 App Paths → 常见安装目录与 `PATH`。自动查找失败时，交互终端会提示输入一次完整路径并保存；非交互环境则提示设置 `LCEDA_CLI`。

如果想手动指定，也可以这样覆盖：

```powershell
# 换成你电脑上的实际安装位置
$env:LCEDA_CLI = "C:\Program Files\JLCEDA Pro\lceda-pro.exe"
```

这样设置只在当前窗口有效，关掉就没了；想一直生效，可以把它加进系统环境变量，或者写进仓库根目录的 `.env` 文件（`probe`、`inspect`、`eco`、`copilot`、`mcp` 等命令启动时都会读取 `.env`，且不会覆盖你已经在终端里设置的环境变量）。

### 1. 下载、装依赖、跑测试

这一步不需要 EDA，可以先确认代码本身没问题：

```powershell
git clone https://github.com/xiaogusi2/jlc-eda-guard.git
cd jlc-eda-guard
npm install
npm run typecheck
npm test
```

测试全绿就可以继续了。

### 2. 确认工具能连上 EDA

把路径换成你自己的工程文件：

```powershell
npm run probe -- --project "C:\path\to\你的工程.eprj3"
```

输出 JSON 里看到 `"ok": true`，并且能读到工程名和器件数，就说明通了。

### 3. 检查工程（只读，不会改文件）

```powershell
npm run inspect -- --project "C:\path\to\你的工程.eprj3"
```

报告会写到 `data/tmp/reports/<工程名>-<时间戳>.json` 和 `.md`。

### 4. 看修改清单，再决定要不要修

先预览：

```powershell
npm run copilot -- --project "C:\path\to\你的工程.eprj3" --desc "帮我看看有什么问题" --dry-run
```

觉得清单没问题，再真正执行：

```powershell
npm run copilot -- --project "C:\path\to\你的工程.eprj3" --desc "自动修复安全项" --apply --yes
```

结果在 `data/tmp/copilot/<工程名>-<时间戳>/` 里，打开 `report.html` 就能看前后对比。

第一次玩建议先把工程文件夹整个复制一份。`--apply`（`eco` 与 `copilot` 相同）只有在你加了 `--yes` 或者交互确认（输入 y）之后才会写工程，非交互环境下未加 `--yes` 会拒绝执行；动手前会把整个工程目录备份到 `data/backups/`。

### 遇到问题先看这里

- **提示找不到 `lceda-pro.exe`**：工具已自动检查环境变量、已记住路径、注册表和常见安装目录；仍找不到时，在交互终端按提示输入一次完整路径（会保存到配置文件），或者设置环境变量 `LCEDA_CLI`（也可写进 `.env`）。
- **`spawn ... ENOENT` / CLI 起不来**：确认装了嘉立创 EDA 专业版；路径带空格的话用双引号包起来。
- **`--project` 报错**：要指向本地的 `.eprj3` 文件（工程文件夹里那个和工程同名的文件），不能是在线链接；路径有中文或空格就用引号。
- **没配 AI Key 能用吗**：能，默认就是本地模式；AI 是可选的，配置方法见 `.env.example`。
- **`benchmark`、`fixtures:inject` 跑不了**：这几个是给我自己批量测试用的，需要本地 `_test/` 样本，仓库里没有。日常用的 `inspect`、`copilot`、`eco` 不受影响。

### 常用命令

| 想做什么 | 命令 |
| --- | --- |
| 看 CLI 通不通 | `npm run probe -- --project <工程>` |
| 只读体检 | `npm run inspect -- --project <工程> [--json 文件] [--md 文件] [--out-dir 目录] [--no-cache]` |
| 预览修复 | `npm run eco -- --project <工程> --dry-run [--only-bom]` |
| 执行修复 | `npm run eco -- --project <工程> --apply [--only-bom] [--yes]` |
| 体检 + 排障 + 修复 + 报告 | `npm run copilot -- --project <工程> [--desc 问题] [--dry-run\|--apply [--yes]] [--interactive] [--no-ai] [--no-vision] [--out-dir 目录] [--no-cache]` |
| 只测 AI 审图 | `npm run copilot -- --project <工程> --ai-check --no-cache` |
| 归档模型测试结果 | `npm run ai:matrix -- --label <模型标签>` |
| 批量测试 | `npm run benchmark`（需要自己准备 `_test/real-boards/`） |
| 启动 MCP 服务 | `npm run mcp` |
| 生成故障样本 | `npm run fixtures:inject`（需要自己准备 `_test/` 样本） |
| 打 Release 压缩包 | `npm run release:pack`（产物在 `dist-release/`，需先 `npm run build`） |

### 给非开发者的 Release 压缩包

Release 页面提供的 `jlc-eda-guard-v1.0.0.zip` 内置编译好的 `dist/`，解压后只需要 Node.js 20+，**不需要 `npm install`**：直接双击 `一键体检.cmd`（或运行 `node dist/cli/copilot.js --project <工程.eprj3> --dry-run --no-ai --no-vision`）。如果本机已安装嘉立创 EDA 专业版，工具会自动探测 `lceda-pro.exe`；找不到时请在终端运行 `npm run inspect -- --project <工程>`（或 `node dist/cli/inspect.js --project <工程>`）按提示输入一次路径，或设置 `LCEDA_CLI` / `.env`。

## 它能做什么

- **体检**：读工程网表、BOM 和画布数据，跑 6 条规则加官方 DRC，输出 JSON、Markdown 和单文件 HTML 报告。
- **BOM 参考**：内置 218 条经官方接口核验的立创基础库料号（覆盖 0402/0603/0805/1206 阻容、常用 MOS/BJT、ESD/TVS、二极管、LED、晶振、磁珠/电感、稳压等），帮忙找缺失编号、缺失参数值、扩展库物料，能替换的会推荐基础库平替。换料费只是粗略估算，不是立创官方报价。
- **自动修复**（可选）：补阻容参数值、写立创编号、补 Type-C CC 下拉和 I2C 上拉。补器件时通过官方 API 放器件、连线、自动找空白处摆放。`--dry-run` 先看清单，`--apply` 才真改。
- **三种用法**：命令行（`inspect` / `eco` / `copilot`）、MCP 服务（`npm run mcp`）、宿主技能（`SKILL.md`）。
- **可选 AI**：接任意 OpenAI 兼容接口，可以做语义审图和截图复核。没配 Key 的时候会自动跳过，不影响本地流程。

### 6 条规则，分别是

1. Type-C 的 CC1、CC2 各自要有独立的 5.1kΩ 下拉（±15%，两个共用或短接都会报；电阻跨接 CC1/CC2 或另一端悬空为错误，串联/ESD 等非下拉拓扑降级为提示，不误报）
2. I2C 的 SDA、SCL 要有上拉（只有另一端接到电源网络的电阻才算有效上拉；串联/终端电阻或另一端悬空的电阻不被当作上拉）
3. UART 的 TX-TX 同向交叉
4. 单端/孤立网络，以及阻容缺参数值
5. IC 电源引脚最近的去耦电容距离超过 8mm（同一 IC 同一电源网络的多个电源脚合并为 1 条警告，保留引脚清单与最远距离）
6. 官方 DRC 分级汇总（`ATTRMATCHCODE`、`CHECKFLOATPIN`、`SHOWDANDLING`、`PCB Netlist Error` 等给中文说明）

## 改工程前它会做什么

这些检查写在 `src/core/constraints.ts` 里，执行前会跑一遍，报告里也会原样写上：

| 动作 | 说明 |
| --- | --- |
| 先备份 | 每次 `--apply` 前，把 `.eprj3` 所在的目录复制到 `data/backups/`（快照目录内写入 `.jlc-eda-guard-snapshot` 标记，按工程名分组各自只保留最近 20 份），并导出改前 PNG |
| 备份有边界 | 若工程直接放在盘符根目录、用户主目录、桌面或文档等公共目录，直接拒绝并提示“请把工程放在独立文件夹内”；目录内有多个 `.eprj3`、超过 2000 个文件或 500MB 时拒绝自动备份，需加 `--force-backup` 手动确认（公共目录仍拒绝）；复制时排除 `.git`、`node_modules`、`data`、`tmp`、`dist`；清理快照只删除带标记的目录，不碰用户自己的其他目录 |
| 不碰样本 | `_test/` 里的原始样本只读，故障注入和修复都只在副本上做 |
| PCB 不一致时不硬同步 | 修复前如果 PCB DRC 有 `Netlist Error` / `Import Changes`，就不自动同步，只在报告里提醒你手动更新 |
| 不碰你的会话 | 只关闭工具自己 `open` 出来的会话，`origin:user` 的一律拒绝 |
| 只改认识的对象 | 补丁类型有白名单，目标位号和网络必须存在于真实 ProjectIR；`powerNet` 必须在网络列表中；`set-value`/`set-lcsc` 只允许白名单属性键；校验不过就直接拒绝，不会先写再报错，也不会在缺 IR 时退化放行 |
| 不猜值 | 阻容缺参数值默认只作为报告建议，不自动生成 `set-value`；只有显式传 `--auto-values` 才写入并带 `confidence` |

## 跑出来的结果

单元测试 100 个，全过（约 5 秒，不需要 EDA）。批量实测 9 个工程（其中 7 块是真实开源板），完整数据在 [`docs/benchmark.md`](docs/benchmark.md)：

- **本工具规则**：9/9 工程 **0 个错误**；61 个警告、2 个提示（同一 IC 同一电源网络的去耦警告已聚合）。
- **可执行 ECO**：**361 条**（批量属性、立创基础库平替等），预计单次下单可省 SMT 换料费 **¥204.00**。
- **官方原生 DRC**：33 个 error / 33 个 warning **原样透传**。这是嘉立创 EDA 自带 DRC 对原工程文件的既有报错（多为原工程网表/封装属性未同步等），未隐藏、未改写，也不是本工具规则产生的误报；请按 EDA 原生报文人工核对处理。

> 读表：`本工具规则` 三列是工具自身规则的错/警/提示；`官方原生 DRC` 两列是嘉立创 EDA 原生 DRC 的错/警。

| 工程 | 规模（器件/网络/图页） | 本工具规则（错/警/提示） | 官方原生 DRC（错/警） | 可执行 ECO | 预计省换料费 | 耗时 |
| --- | --- | --- | --- | ---: | ---: | ---: |
| GD32E230_copy+(1)_copy_copy | 65 / 70 / 2 | 0 / 3 / 0 | 9 / 12 | 1 | ¥3.00 | 19.6 s |
| STM32H743IIT6开发板 | 243 / 262 / 32 | 0 / 7 / 0 | 0 / 1 | 99 | ¥48.00 | 94.6 s |
| demo-faulty/示例工程_故障样本 | 32 / 16 / 1 | 0 / 5 / 0 | 5 / 5 | 0 | ¥0.00 | 18.9 s |
| demo/示例工程_快速入门 | 33 / 16 / 1 | 0 / 3 / 0 | 1 / 4 | 0 | ¥0.00 | 18.3 s |
| stm32fc6r8_copy | 58 / 70 / 1 | 0 / 2 / 0 | 1 / 0 | 29 | ¥24.00 | 18.6 s |
| stm32h563_controller | 382 / 380 / 14 | 0 / 29 / 2 | 1 / 3 | 183 | ¥66.00 | 40.9 s |
| 多路直流稳压电源板-V1.0.0-20261122_copy_copy | 35 / 15 / 1 | 0 / 2 / 0 | 0 / 0 | 3 | ¥6.00 | 16.8 s |
| 立创·梁山派开发板 | 85 / 133 / 2 | 0 / 3 / 0 | 16 / 7 | 46 | ¥30.00 | 23.6 s |
| 项目神器ESP32+STM32+继电器 | 99 / 127 / 1 | 0 / 7 / 0 | 0 / 1 | 0 | ¥27.00 | 20.0 s |
| **合计** | 1032 / 1089 / - | **0 / 61 / 2** | 33 / 33 | 361 | ¥204.00 | 271.3 s |

9 个样本合计 33 个错误全部来自嘉立创官方原生 DRC 报错（`NATIVE_DRC`），未隐藏、未改写；其中 7 块真实开源板的本工具规则错误均为 **0**。完整报告中的结论仍分三种：`pass`（✅ 通过）、`warn`（⚠️ 有警告，建议核对）、`fail`（❌ 不通过），由规则与官方 DRC 综合得出。

![report.html 效果预览](docs/screenshots/report-preview.png)

上图是当前版本对 `STM32H743IIT6开发板` 真实开源工程的 `report.html` 顶部（纯本地确定性报告，未使用 AI）：结论为 ⚠️ 有警告（建议核对），0 错误 / 8 警告 / 0 提示，99 条可执行 ECO、预计省 ¥48.00，与上表数字一致。

这里要说明一下：表里的“错误/警告”是**工具规则和官方 DRC 的检查结果**，不是给开源板打“质量差”的标签，更不等于板子不能工作。开源也不等于零缺陷——公开的是设计文件，不代表设计文件里没有遗留的 DRC、没同步的网表或没清掉的警告。按这次跑出来的结果，梁山派的 16 个“错误”全部是官方 DRC 原生报错（NATIVE_DRC）；原先的 2 个屏幕接口 I2C 启发式项已降级为警告（提示确认是否为 SPI 或由模块侧上拉），均需人工核对，不是“开源板有问题”的定论。

v1.0.0 修正了 3 类规则误报，同时不隐藏任何真实官方 DRC 报错：① `+3.3V` / `3.3V` / `1.8V` / `2.5V` / `3.0V` / `1.2V` / `24V` / `48V` 等电源写法现在都能被识别（同时避免把 `V1`、`5V_FLAG_ERR` 当电源）；② 直接连接内置 Rd 下拉 / PD 协议芯片（CH224K、FUSB302、STUSB4500、IP2721、LDR6023、TPS6598*、CYPD* 等）的 CC 网络降级为提示（`CC_PD_IC_INTEGRATED`），不再自动补多余下拉；③ `LCD_*` / `OLED_*` / `TFT_*` / `DISP_*` / `SPI_*` 等疑似屏幕/外接模块 I2C 总线降级为警告，不再自动补上拉；标准 `I2C_SDA` / `I2C1_SCL` / `SCL` / `SDA` 仍保持严格检查。后续又把同一 IC 同一电源网络的多条去耦警告聚合为 1 条、并把基础库字典从 46 条扩充到 218 条：与 v1.0.0 发布时（33 错误 / 121 警告 / 334 ECO / ¥129）相比，当前为 33 错误 / 94 警告 / 361 条可执行 ECO、预计省 ¥204（警告 -27 来自去耦聚合，ECO +27 来自更多扩展物料可平替）；所有真实官方 DRC 报错仍然如实保留。

AI 部分已完成真实多模态模型联调：**qwen3-vl-plus（阿里云百炼多模态）** 通过 `npm run ai:matrix` 实测，语义审图返回 5 条风险、视觉复核返回 5 条版面问题，`ai-review.json` / `ai-vision.json` 均正常落盘并渲染进报告；多模型矩阵与可点击证据见 [`docs/compat.md`](docs/compat.md)（证据归档在 `docs/ai-matrix/`，链接均为相对路径）。另有本地 mock 链路自测与其他模型失败记录，未实测型号不写成通过。

## 更多用法

### MCP 服务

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

提供了 6 个工具：`inspect_project`、`run_rules`、`audit_bom`、`plan_eco`、`apply_eco`、`explain_project`。和命令行共用同一套代码。

`apply_eco` 的写入门禁默认关闭：除客户端传 `confirm: true` 外，服务端还必须以 `JLC_EDA_ALLOW_APPLY=1` 启动（或给 `npm run mcp` 加 `--allow-apply`），否则一律返回“已禁用写入，只能调用 plan_eco 预览”，不生成备份也不改工程。`plan_eco` 与 `inspect_project` 等只读工具不受限制。

宽范围备份（多 `.eprj3` / 超大目录）在 MCP 中不能由客户端参数自报，只能由服务端启动时设置 `JLC_EDA_ALLOW_WIDE_BACKUP=1`（或 `--allow-wide-backup`）开启；公共目录仍永久拒绝。

### 作为技能接入

根目录的 `SKILL.md` 可以直接给支持技能的宿主使用，里面写了触发词、命令、输出目录和限制。

### 用 AI

```powershell
Copy-Item .env.example .env   # 填 AI_BASE_URL / AI_API_KEY / AI_MODEL
npm run copilot -- --project "C:\path\to\你的工程.eprj3" --desc "帮我体检并修复安全问题" --apply --yes
```

配好以后会多三件事：语义审图（`ai-review.json`）、`--interactive` 下的 Tool Calling 流程（`inspect_project → audit_bom → plan_eco → apply_eco → 复检`）、`--apply` 后把结果截图给视觉模型看一看（`ai-vision.json`）。任何一步出错都会跳过 AI 部分，不会挡住本地流程。`--no-ai` / `--no-vision` 可以关掉。

**AI 会发送什么**：仅当配置了 `AI_API_KEY` 且未传 `--no-ai` / `--no-vision` 时，才会向 `AI_BASE_URL` 发起请求：
- 语义审图：`src/agent/ai.ts` 生成的工程简报（器件位号/名称/值/封装/立创编号、网络连接清单、BOM/规则摘要；超过 60,000 字符会截断并在 prompt 与报告中标明 `已截断`）以及用户输入的 `--desc` 问题；
- 视觉复核：修改后原理图截图（PNG 以 data URL 形式放入多模态消息）与问题描述；
- 不会发送 `.env` 内容、密钥、CLI 日志或其他工程目录文件。交互模式中 AI 通过工具调用获得与本地一致的 JSON 结果。
- 完全离线方式：不设置 `AI_API_KEY`（默认即离线确定性模式），或显式加 `--no-ai --no-vision`；此时 `ai-review.json` / `ai-vision.json` 不会生成。

### 备份范围、保留策略与手动恢复

- 备份发生在任何写入之前：把工程所在目录复制到 `data/backups/<工程名>-<时间戳>/`，改前截图保存在 `data/tmp/eco/<工程名>/before.png`。
- 仅备份 `dirname(projectPath)`（工程自己的独立文件夹），排除 `.git`、`node_modules`、`data`、`tmp`、`dist` 等目录；公共目录（盘符根、主目录、桌面、文档等）会被拒绝；多 `.eprj3` / >2000 文件 / >500MB 需 `--force-backup`。
- 每次备份后自动清理：只删除带 `.jlc-eda-guard-snapshot` 标记的本工具快照，并按工程名分组各自保留最近 20 份；`data/backups/` 下用户自己的目录不会被动到。
- 手动恢复：报告「备份、同步与回滚」会给出覆盖命令，例如：

```powershell
Remove-Item -Recurse -Force "C:\path\to\工程目录"
Copy-Item -Recurse "data\backups\工程名-时间戳" "C:\path\to\工程目录"
```

恢复后重新运行 `npm run inspect -- --project <路径>` 确认问题数回到修复前；整个过程不需要 EDA 参与，删除旧工程文件前请确认路径无误。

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
tests/            helpers.ts ir-postcompute/rules/bom/constraints/apply-backup/project-scope/cache/zip/llm/ai/mcp/planner/cli/scripts 等测试
data/             jlc-basic-parts.json(基础库字典) ai-models.example.json
docs/             benchmark.md compat.md phase0-baseline.md demo-script.md
docs/screenshots/ report.html 效果预览图
_test/            本地样本工程（不入库，见 _test/README.md）
SKILL.md  README.md  LICENSE(MIT)  CHANGELOG.md  .env.example  package.json  tsconfig.json
```

## 开发

```powershell
npm run build              # tsc → dist/
npm run typecheck          # src 类型检查
npm run typecheck:tests    # tests 类型检查
npm test                   # 跑单元测试
npm run benchmark          # 批量测试，生成 docs/benchmark.md（需准备 _test/real-boards/）
npm run release:pack       # 生成 dist-release/jlc-eda-guard-v<version>.zip（先 npm run build）
```

## 目前还不支持 / 需要注意

- 规则是启发式的，不是完备验证：CC 容差 ±15%，去耦阈值 8mm，I2C/UART 靠网络名和引脚名识别，命名不规范的可能不报，也可能需要你人工复核。
- 自动修复只改原理图。PCB 只有在修复前本来就与原理图一致时才会自动同步，不一致时会跳过并提醒你手动更新。PCB 自动重排/布线没做（PCB 源编辑 API 官方还标着 alpha）。
- BOM 字典 218 条都通过官方接口核验过（`verified=true`），但接口不返回价格，字典里的价格和换料费都是参考估算，下单前请去立创商城看实时价。
- 只支持本地 `.eprj3`，在线工程链接会被拒绝。`.eprj3` 是文件夹结构，备份和移动要整个目录一起；Windows 路径含空格/中文时请始终用引号包裹传给 `--project`。
- 读写工程必须本机装了嘉立创 EDA 专业版；不过纯规则、BOM 和单元测试不依赖 EDA。CLI 路径会自动探测（`LCEDA_CLI` → 已记住路径 → Windows 注册表 → 常见安装目录 / `PATH`），交互终端下自动探测失败可输入一次并记住；`LCEDA_CLI` 若显式设置但路径无效会直接报错，不会静默回退。
- 多图页工程：`getPngFile` 返回 ZIP 时只支持标准 ZIP（store/deflate），**不支持 ZIP64 与加密包**；解压有 50MB 上限（防 ZIP 炸弹），越界/超限/声明大小不符会报错而不是静默截断。自动解出所有图页，封面取第一页；PDF、Gerber 等制造数据导出还没做。
- 真实 AI 多模型兼容性目前只实测通过 qwen3-vl-plus（阿里云百炼多模态），其他候选模型待测；本地 mock 只用于链路自测。`--interactive` 的 Tool Calling 需要手动运行验证。`AI_API_KEY` 等只从进程环境变量和本地 `.env` 读取，`.env` 已被 `.gitignore` 忽略。
- MCP 写入门禁默认关闭；`apply_eco` 需要服务端 `JLC_EDA_ALLOW_APPLY=1`（或 `--allow-apply`）加客户端 `confirm: true` 双闸门。宽范围备份（多 `.eprj3` / 超预算目录）在 MCP 中只能由服务端 `JLC_EDA_ALLOW_WIDE_BACKUP=1`（或 `--allow-wide-backup`）开启，客户端无法自报。
