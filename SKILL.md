---
name: jlc-eda-guard
description: 嘉立创 EDA 专业版（EasyEDA Pro / lceda-pro）.eprj3 工程审图排雷、ECO 自动修复与 BOM 基础库降本。当用户提到“审图/体检/排雷/DRC/原理图检查/ECO/自动修复/BOM 降本/立创基础库平替/换料费”，或给出 .eprj3 工程并希望排查故障（Type-C CC 下拉、I2C 上拉、UART 交叉、单端悬空网络、缺参数值、去耦电容距离、PCB DRC）时使用。确定性核心（ProjectIR + 规则 + BOM + ECO）为底座，可选接入 OpenAI 兼容多模型 AI 做语义审图与视觉复核（未配置密钥自动降级为纯本地模式）。
---

# jlc-eda-guard

**单一核心工具**：`.eprj3` 审图排雷 + ECO 修复 + BOM 降本。CLI 与 MCP 均复用 `src/core/pipeline.ts`、`src/rules/`、`src/bom/`、`src/eco/`、`src/agent/` 同一套底层代码，架构极简。

## 触发词

审图、体检、排雷、原理图检查、DRC、为什么不通过、ECO、自动修复、BOM、降本、立创基础库、平替、换料费、Type-C CC、I2C 上拉、UART 交叉、单端网络、缺值、去耦电容距离、PCB DRC、netlist error、生成报告、HTML 报告。

## 前置条件

- Node.js >= 20，仓库内 `npm install`（运行时依赖 `tsx`，开发依赖 `typescript` 与 `@types/node`）。
- 本机已安装嘉立创 EDA 专业版（v4.1.70+）。工具会自动探测 `lceda-pro.exe`：环境变量 `LCEDA_CLI` → 已记住的路径（默认 `%APPDATA%\jlc-eda-guard\config.json`，可用 `JLC_EDA_GUARD_CONFIG` 覆盖）→ Windows 注册表卸载项 / App Paths → 常见安装目录与 `PATH`；交互终端下自动查找失败会提示输入一次并记住。也可用 `.env` 或环境变量 `LCEDA_CLI` 手动覆盖。
- 工程为本地 `.eprj3` 路径；在线工程标识/URL 暂不支持（需先下载到本地）。

## CLI 命令

```powershell
# 环境与 CLI 连通探针
npm run probe -- --project "<工程.eprj3>"

# 工程体检（JSON + Markdown；确定性 6 条规则 + BOM + 官方 DRC）
npm run inspect -- --project "<工程.eprj3>" [--json out.json] [--md out.md] [--out-dir dir] [--no-cache]

# ECO 预览与执行
npm run eco -- --project "<工程.eprj3>" --dry-run
npm run eco -- --project "<工程.eprj3>" --apply [--only-bom] [--yes]
# --apply：先备份整个工程目录到 data/backups/ + 改前截图 → 执行补丁 → 改后截图 → 复检 → 对比报告

# 统一入口：中文问题描述 + 工程路径 → 排障结论 + ECO 方案 + 前后对比 + 自包含 report.html
npm run copilot -- --project "<工程.eprj3>" --desc "为什么过不了？CC 下拉有问题吗？" --apply --yes
npm run copilot -- --project "<工程.eprj3>" --desc "BOM 还有哪些可以换成基础库？" --dry-run
# 交互式对话（自然语言 Tool Calling；无 AI_API_KEY 时本地确定性兜底）
npm run copilot -- --project "<工程.eprj3>" --interactive
```

默认输出到 `data/tmp/`：`reports/`（体检/对比 Markdown+JSON）、`copilot/<工程名>-<时间戳>/`（before.json、report-before.md、plan.json、consultation.json、after.json、report-after.md、compare.md、result.json、report.html；启用 AI 时另含 ai-review.json / ai-vision.json；交互模式另含 chat.jsonl）、`eco/<工程名>/before.png|after.png`、备份在 `data/backups/`，IR 缓存在 `data/tmp/ir-cache/`。

`--apply` 默认需要交互确认（输入 y）或显式 `--yes` 自动确认；非交互环境下未加 `--yes` 会拒绝修改工程。

### 可选 AI 配置（OpenAI 兼容接口）

```powershell
$env:AI_BASE_URL = "https://api.deepseek.com"   # 或任意 OpenAI 兼容网关 / 本地模型地址
$env:AI_API_KEY  = "sk-..."
$env:AI_MODEL    = "deepseek-chat"              # 视觉模型示例：qwen-vl-max / gpt-4o / gemini-...
npm run copilot -- --project "<工程.eprj3>" --desc "帮我体检并修复安全问题，把扩展库换成基础库" --apply --yes
```

配置后自动启用三项 AI 能力（均与确定性硬规则互补，失败自动降级，不阻断流程）：
1. **深度语义审图**：把 ProjectIR + 规则结果 + BOM 审计交给模型，输出硬规则难覆盖的逻辑风险（电源域/配置脚/去耦/保护等），写入 `ai-review.json`。
2. **自然语言驱动闭环**：`--interactive`（或无 Key 时的本地关键词兜底）下，模型通过 Tool Calling 调度 `inspect_project → audit_bom → plan_eco → apply_eco（需确认/--yes）→ 复检`。
3. **多模态视觉复核**：`--apply` 后把 `after.png` 交给视觉模型检查压字、可读性与方向，写入 `ai-vision.json`；模型不支持图片时自动降级并在报告里说明。

可用 `--no-ai` / `--no-vision` 显式关闭。

## MCP 服务（stdio，JSON-RPC，按行）

启动：

```powershell
npm run mcp
# 或：npx tsx src/mcp/server.ts
```

MCP 客户端配置示例（把 cwd 指向本仓库根目录即可）：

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

暴露工具（参数均为 JSON 对象，全部复用同一套底层）：

| 工具 | 作用 | 关键参数 |
| --- | --- | --- |
| `inspect_project` | 体检：IR + 6 条规则 + BOM + 官方 DRC | `{ "project": "绝对路径.eprj3", "noCache": false }` |
| `run_rules` | 只跑确定性排雷规则 | `{ "project": "..." }` |
| `audit_bom` | BOM 审计 + 基础库平替 + 换料费估算 | `{ "project": "..." }` |
| `plan_eco` | 只读生成 ECO 修改变更清单（dry-run） | `{ "project": "...", "includeCircuitRepair": true }` |
| `apply_eco` | 备份/截图/执行补丁/复检/对比/HTML | `{ "project": "...", "confirm": true }`（需服务端 `JLC_EDA_ALLOW_APPLY=1` 或 `--allow-apply` 开启写入，且客户端显式 `confirm: true`；否则返回“已禁用写入，只能调用 plan_eco 预览”） |
| `explain_project` | 确定性排障：根因/影响/建议/可自动修复性 | `{ "project": "...", "question": "为什么过不了？" }` |

## 输入 JSON（ECO 修改清单，`plan.json`）

```json
{
  "schemaVersion": 1,
  "projectPath": "C:/.../工程.eprj3",
  "createdAt": "2026-12-15T10:00:00.000Z",
  "patches": [
    { "id": "p1", "kind": "set-value", "target": "R22", "title": "...", "detail": "...", "fixExpectation": "...", "params": { "designator": "R22", "Value": "4.7k", "Name": "4.7k" } },
    { "id": "p2", "kind": "set-lcsc", "target": "R21", "params": { "designator": "R21", "Supplier Part": "C25905", "LCSC Part Name": "0402 5.1kΩ ±1% 厚膜电阻", "JLCPCB Part Class": "Basic Part" } },
    { "id": "p3", "kind": "add-cc-pulldown", "target": "J1.CC2", "params": { "designator": "R23", "connector": "J1", "pinName": "CC2", "value": "5.1k", "flagType": "Ground", "powerNet": "GND", "net": "CC2", "deviceName": "0402", "lcsc": "C25905", "lcscName": "...", "anchorX": -40, "anchorY": -30 } },
    { "id": "p4", "kind": "add-i2c-pullup", "target": "I2C_SDA", "params": { "designator": "R24", "connector": "J1", "pinName": "SBU1", "value": "4.7k", "flagType": "Power", "powerNet": "VCC", "net": "I2C_SDA", "deviceName": "0402", "lcsc": "C25900", "lcscName": "...", "anchorX": -40, "anchorY": -30 } }
  ],
  "summary": { "total": 4, "byKind": { "set-value": 1, "set-lcsc": 1, "add-cc-pulldown": 1, "add-i2c-pullup": 1 } }
}
```

## 能力清单

1. **ProjectIR 提取**（`src/eprj3/`）：官方网表 + BOM + 画布遍历 + 官方 sch_Drc/pcb_Drc + PCB 焊盘坐标（mil→mm），一次性单会话提取并缓存。
2. **6 条确定性规则**（`src/rules/`）：Type-C CC1/CC2 独立 5.1kΩ 下拉；I2C SDA/SCL 上拉；UART 同向命名交叉；单端/孤立网络 + 阻容缺值；IC 电源引脚最近去耦电容 > 8mm；官方 DRC 聚合（含 PCB No Connection 定位到焊盘/网络/坐标）。
3. **BOM 审计与基础库平替**（`src/bom/` + `data/jlc-basic-parts.json`）：218 条常用基础库字典（覆盖 0402/0603/0805/1206 阻容、常用 MOS/BJT、ESD/TVS、二极管、LED、晶振、磁珠/电感、稳压；全部 218/218 已通过官方客户端 `LIB_Device.getByLcscIds` 逐颗核验并标记 `verified=true`，`aliases` 支持型号/颜色匹配）；抓缺立创编号、缺参数值、扩展/未知库；按同封装 + 同电气规格推荐基础库料号；换料费口径见报告（默认 ¥3.00/颗唯一扩展物料/单，可在字典 assumptions 中调整）。
4. **安全 ECO**（`src/eco/`）：修改前整目录备份 + PNG 截图；dry-run 预览；批量补值/写立创编号；补 Type-C CC 下拉与 I2C 上拉（真实 API 增器件、布线，布局自动避让文字/器件/图框/二维码）；`--apply` 后自动复检 + 前后对比 + HTML；PCB 与原理图原本不一致时跳过自动 `importChanges` 并在报告标注待手动同步。
5. **排障 + AI Agent**（`src/agent/`）：无 Key 时确定性排障（中文问题描述 → 根因/影响位号网络/ECO 可自动修复性/建议命令）；配置 `AI_BASE_URL/AI_API_KEY/AI_MODEL` 后追加 OpenAI 兼容语义审图、Tool Calling 闭环与 after.png 视觉复核，失败优雅降级。
6. **统一入口**：`npm run copilot` 打包 JSON + Markdown + 自包含单文件 `report.html`（内嵌前后截图 base64，无外部 CDN）；`npm run mcp` 暴露业务级 MCP 工具；根目录 `SKILL.md` 供宿主技能挂接。

## 示例

```powershell
npm run copilot -- --project "C:\path\to\你的工程.eprj3" --desc "CC 下拉和 I2C 上拉为什么会报错？" --apply --yes
```

> 仓库不包含示例工程文件；上面的路径请换成你自己的本地 `.eprj3`。首次使用建议先 `--dry-run` 看清单，再加 `--apply --yes`。

输出交付目录下：
- `report.html` — 打开即可看：结论/问题数对比、逐规则对比、排障结论、问题清单、BOM 降本明细、ECO 修改清单、前后截图、备份与回滚。
- `result.json` / `compare.md` / `consultation.json` / `plan.json` — 机器可读结果。

## 限制与注意

- 不猜 API：所有 EDA API 均在项目开发过程中经 `lceda-pro doc api` 查证并实测；CLI 走 `LCEDA_CLI` + Node spawn + `--code-file`，只使用自己创建的会话并在 `finally` 中 `close --destroy`，不触碰 `origin:user` 会话。
- 非 R/C 平替依赖型号/别名命中（`component.value/name/device`），无法智能选型未知器件；字典编号/封装/规格/基础库属性已经官方接口核验（`npm run dict:verify` 可复查），但**价格**为千片参考估算（接口不返回价格），下单前请以立创商城页面为准。
- 在线工程、BOM 导出 Excel 排版、PCB 自动重排布线不在当前确定性闭环内；原理图修改后若 PCB 原本不一致，需在 EDA 中手动“更新/转换原理图到 PCB”。
- 报告中的“预计省换料费”为口径估算，非立创官方报价。
