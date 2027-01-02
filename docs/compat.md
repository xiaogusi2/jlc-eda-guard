# 多模型兼容性验证矩阵（AI 评审可选能力）

- 生成时间：2027-01-02T13:02:53.306Z
- 记录数：3（全部通过 2 / 部分通过 0 / 失败 1）
- 测试入口：`npx tsx scripts/ai-matrix.ts`（对每个模型运行 `copilot --ai-check`，只读、不修改工程）
- 归档：`data/ai-matrix/records.json`（机器可读）+ `data/tmp/ai-matrix/<label>/`（本地运行产物）；加 `--publish` 时另存可提交证据到 `docs/ai-matrix/<label>/`（ai-review.json / ai-vision.json / report.html）

> 说明：这里只登记**真实跑过**的模型记录，不把未实测的型号写成通过。本地 mock 仅用于验证链路，已明确标注，不代表任何真实模型兼容性。核心确定性能力（规则 / BOM / ECO / 报告）不依赖任何 AI，未配置密钥时自动走纯本地模式。

## 真实运行记录

| 模型标签 | 接口 Host | 模型 | 语义审图 | 视觉复核 | 结论 | 耗时 | 证据 |
| --- | --- | --- | --- | --- | --- | ---: | --- |
| local-mock (self-test)（本地 mock，非真实模型） | http://127.0.0.1:8787/v1 | mock-vl | ✅ 1 条风险 | ✅ 1 条版面问题 | passed | 33.7 s | [report.html](ai-matrix/local-mock-self-test/report.html) |
| qwen-vl-max（阿里云百炼多模态） | https://dashscope.aliyuncs.com/compatibl… | qwen-vl-max | ❌ AI 接口 HTTP 404：{"error":{"message":"Model not exist.","id":"… | ❌ 视觉复核失败（模型可能不支持多模态）：AI 接口 HTTP 404：{"error":{"message":"Model… | failed | 49.1 s | [report.html](ai-matrix/qwen-vl-max/report.html) |
| qwen3-vl-plus（阿里云百炼多模态） | https://dashscope.aliyuncs.com/compatibl… | qwen3-vl-plus | ✅ 5 条风险 | ✅ 5 条版面问题 | passed | 76.5 s | [report.html](ai-matrix/qwen3-vl-plus/report.html) |

## 逐模型证据摘要

### local-mock (self-test)

- 运行时间：2026-12-15T11:29:12.943Z · 耗时 33.7 s · 进程退出码 0
- 接口：`http://127.0.0.1:8787/v1` · 模型：`mock-vl`
- 语义审图：通过，summary = mock 语义审图：仅验证请求/解析/报告渲染链路，不代表真实模型结论
- 视觉复核：通过，summary = mock 视觉复核：版面整体可读（本地 mock 自动生成，仅验证链路）
- 备注：本地 mock，非真实模型
- 证据目录：`docs/ai-matrix/local-mock-self-test` · report.html：`docs/ai-matrix/local-mock-self-test/report.html`

### qwen-vl-max

- 运行时间：2026-12-29T08:43:53.183Z · 耗时 49.1 s · 进程退出码 0
- 接口：`https://dashscope.aliyuncs.com/compatible-mode/v1` · 模型：`qwen-vl-max`
- 语义审图：失败：AI 接口 HTTP 404：{"error":{"message":"Model not exist.","id":"0160eded-b555-9167-972d-f34e719f5350","type":"invalid_request_error","code":"model_not_found"}}
- 视觉复核：失败：视觉复核失败（模型可能不支持多模态）：AI 接口 HTTP 404：{"error":{"message":"Model not exist.","id":"e0dc3373-cb44-96c3-839a-79e48ac6747b","type":"invalid_request_error","code":"model_not_found"}}
- 备注：阿里云百炼多模态
- 证据目录：`docs/ai-matrix/qwen-vl-max` · report.html：`docs/ai-matrix/qwen-vl-max/report.html`

### qwen3-vl-plus

- 运行时间：2026-12-29T08:45:59.240Z · 耗时 76.5 s · 进程退出码 0
- 接口：`https://dashscope.aliyuncs.com/compatible-mode/v1` · 模型：`qwen3-vl-plus`
- 语义审图：通过，summary = 原理图存在多处硬规则已报错的问题（如CC2悬空、I2C无上拉、UART TX并联），另发现未被硬规则覆盖的逻辑风险：I2C_SDA误接SBU1引脚、CH340N未供电/未接地、U10大量引脚悬空且关键配置脚未处理、R22阻值缺失导致上拉失效。
- 视觉复核：通过，summary = 该图为原理图设计流程说明文档，非实际原理图；右侧为示例原理图片段（含‘方波产生电路’和‘正弦波转换电路’），整体版面基本清晰，但存在局部可读性问题。
- 备注：阿里云百炼多模态
- 证据目录：`docs/ai-matrix/qwen3-vl-plus` · report.html：`docs/ai-matrix/qwen3-vl-plus/report.html`

## 如何补测（拿到不同模型的真实记录）

单模型（推荐先手工填 `.env`：`AI_BASE_URL` / `AI_API_KEY` / `AI_MODEL`，参考 `.env.example`）：

```powershell
npm run ai:matrix -- --project "_test/protocol-fixture/示例工程_快速入门.eprj3" --label "qwen3-vl-plus" --publish
```

加 `--publish` 会把 `ai-review.json` / `ai-vision.json` / `report.html` 复制到 `docs/ai-matrix/<label>/`，供评委直接打开；提交前请确认报告里不含敏感工程数据。

多模型批量（每个模型用自己的密钥环境变量，示例见 `data/ai-models.example.json`）：

```powershell
Copy-Item data/ai-models.example.json data/ai-models.json  # 填入密钥或环境变量名后：
npm run ai:matrix -- --models data/ai-models.json
```

## 建议补测的候选（**未实测**，仅作清单）

| 厂商/网关 | 示例 AI_BASE_URL | 示例模型 | 状态 |
| --- | --- | --- | --- |
| DeepSeek | https://api.deepseek.com | deepseek-chat | 待实测（文本；视觉需换多模态模型） |
| 阿里云百炼 | https://dashscope.aliyuncs.com/compatible-mode/v1 | qwen3-vl-plus | qwen3-vl-plus（多模态） | 已实测 |
| 智谱 | https://open.bigmodel.cn/api/paas/v4 | glm-4-plus / glm-4v-plus | 待实测 |
| OpenAI | https://api.openai.com/v1 | gpt-4o-mini | 待实测 |
| 任意 OpenAI 兼容网关/本地模型 | 按网关地址 | 按模型名 | 待实测 |

## 结论口径与已知限制

- “通过”= `copilot --ai-check` 退出码 0 且 ai-review.json（语义审图）与 ai-vision.json（视觉复核）均 `ok:true`；视觉复核失败（例如模型不支持图片）时为“部分通过”并在报告注明降级。
- 本脚本覆盖：OpenAI 兼容 `/chat/completions` 文本调用与 `image_url` 多模态调用；**不覆盖**交互式 Tool Calling（需人工运行 `npm run copilot -- --project <...> --interactive` 验证，记录未纳入本矩阵）。
- 模型输出为概率性结果，仅作确定性规则之外的补充提示，不构成设计正确性保证；硬规则/官方 DRC/复检结果始终是主判据。
- 密钥仅从本地环境变量/`.env` 读取，不写入归档文件与 docs；归档只记录接口 host 与模型名。
