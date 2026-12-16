# 多模型兼容性验证矩阵（AI 评审可选能力）

- 生成时间：2026-12-15T11:29:12.945Z
- 记录数：1（全部通过 1 / 部分通过 0 / 失败 0）
- 测试入口：`npx tsx scripts/ai-matrix.ts`（对每个模型运行 `copilot --ai-check`，只读、不修改工程）
- 归档：`data/ai-matrix/records.json`（机器可读）+ `data/tmp/ai-matrix/<label>/`（ai-review.json / ai-vision.json / report.html）

> 说明：这里只登记**真实跑过**的模型记录，不把未实测的型号写成通过。本地 mock 仅用于验证链路，已明确标注，不代表任何真实模型兼容性。核心确定性能力（规则 / BOM / ECO / 报告）不依赖任何 AI，未配置密钥时自动走纯本地模式。

## 真实运行记录

| 模型标签 | 接口 Host | 模型 | 语义审图 | 视觉复核 | 结论 | 耗时 | 证据 |
| --- | --- | --- | --- | --- | --- | ---: | --- |
| local-mock (self-test)（本地 mock，非真实模型） | http://127.0.0.1:8787/v1 | mock-vl | ✅ 1 条风险 | ✅ 1 条版面问题 | passed | 33.7 s | [data\tmp\a…](data/tmp/ai-matrix/local-mock-self-test) |

## 逐模型证据摘要

### local-mock (self-test)

- 运行时间：2026-12-15T11:29:12.943Z · 耗时 33.7 s · 进程退出码 0
- 接口：`http://127.0.0.1:8787/v1` · 模型：`mock-vl`
- 语义审图：通过，summary = mock 语义审图：仅验证请求/解析/报告渲染链路，不代表真实模型结论
- 视觉复核：通过，summary = mock 视觉复核：版面整体可读（本地 mock 自动生成，仅验证链路）
- 备注：本地 mock，非真实模型
- 证据目录：`data\tmp\ai-matrix\local-mock-self-test` · report.html：`data\tmp\ai-matrix\local-mock-self-test\report.html`

## 如何补测（拿到不同模型的真实记录）

单模型（推荐先手工填 `.env`：`AI_BASE_URL` / `AI_API_KEY` / `AI_MODEL`，参考 `.env.example`）：

```powershell
npm run ai:matrix -- --project "_test/protocol-fixture/示例工程_快速入门.eprj3" --label "deepseek-chat"
```

多模型批量（每个模型用自己的密钥环境变量，示例见 `data/ai-models.example.json`）：

```powershell
Copy-Item data/ai-models.example.json data/ai-models.json  # 填入密钥或环境变量名后：
npm run ai:matrix -- --models data/ai-models.json
```

## 建议补测的候选（**未实测**，仅作清单）

| 厂商/网关 | 示例 AI_BASE_URL | 示例模型 | 状态 |
| --- | --- | --- | --- |
| DeepSeek | https://api.deepseek.com | deepseek-chat | 待实测（文本；视觉需换多模态模型） |
| 阿里云百炼 | https://dashscope.aliyuncs.com/compatible-mode/v1 | qwen-plus / qwen-vl-max | 待实测 |
| 智谱 | https://open.bigmodel.cn/api/paas/v4 | glm-4-plus / glm-4v-plus | 待实测 |
| OpenAI | https://api.openai.com/v1 | gpt-4o-mini | 待实测 |
| 任意 OpenAI 兼容网关/本地模型 | 按网关地址 | 按模型名 | 待实测 |

## 结论口径与已知限制

- “通过”= `copilot --ai-check` 退出码 0 且 ai-review.json（语义审图）与 ai-vision.json（视觉复核）均 `ok:true`；视觉复核失败（例如模型不支持图片）时为“部分通过”并在报告注明降级。
- 本脚本覆盖：OpenAI 兼容 `/chat/completions` 文本调用与 `image_url` 多模态调用；**不覆盖**交互式 Tool Calling（需人工运行 `npm run copilot -- --project <...> --interactive` 验证，记录未纳入本矩阵）。
- 模型输出为概率性结果，仅作确定性规则之外的补充提示，不构成设计正确性保证；硬规则/官方 DRC/复检结果始终是主判据。
- 密钥仅从本地环境变量/`.env` 读取，不写入归档文件与 docs；归档只记录接口 host 与模型名。
