# 批量体检基准（scripts/benchmark.ts）

- 生成时间：2026-12-15T12:44:01.182Z
- 扫描目录：`_test\real-boards`
- 工程数量：8（成功 8 / 失败 0）
- 总耗时：215.6 s
- 环境：Node v26.14.0 · 官方 CLI：`E:/CloudDownloads/lceda-pro/lceda-pro.exe`
- 模式：只读体检 + BOM 审计 + ECO 计划 --dry-run（不写入任何 `.eprj3`，不调用 session apply）

> 说明：本目录包含 4 个真实开源工程（GD32E230、stm32fc6r8、多路直流稳压电源板、立创·梁山派开发板）与官方示例/故障注入/协议规则/多图页样本，均为非保密样本。把更多真实工程目录放入 `_test/real-boards/` 后重跑 `npx tsx scripts/benchmark.ts` 即可扩充基线；标注意见见文末“口径说明”。

## 汇总表

| 工程 | 器件数 | 网络数 | 图页 | PCB 器件 | 错误 | 警告 | 提示 | 可执行 ECO | 预计节省换料费 | 耗时 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| GD32E230_copy+(1)_copy_copy/GD32E230_copy+(1)_copy_copy.eprj3 | 65 | 70 | 2 | 57 | 9 | 18 | 0 | 1 | ¥3.00 | 36.5 s |
| demo-faulty/示例工程_故障样本.eprj3 | 32 | 16 | 1 | 33 | 5 | 11 | 0 | 1 | ¥0.00 | 29.3 s |
| demo/示例工程_快速入门.eprj3 | 33 | 16 | 1 | 33 | 1 | 8 | 0 | 0 | ¥0.00 | 20.8 s |
| multipage/示例工程_快速入门.eprj3 | 33 | 16 | 2 | 33 | 1 | 8 | 0 | 0 | ¥0.00 | 25.8 s |
| protocol-fixture/示例工程_快速入门.eprj3 | 6 | 6 | 1 | 33 | 4 | 7 | 0 | 4 | ¥3.00 | 23.0 s |
| stm32fc6r8_copy/stm32fc6r8_copy.eprj3 | 58 | 70 | 1 | 58 | 1 | 6 | 0 | 24 | ¥15.00 | 27.2 s |
| 多路直流稳压电源板-V1.0.0-20261122_copy_copy/多路直流稳压电源板-V1.0.0-20261122_copy_copy.eprj3 | 35 | 15 | 1 | 35 | 0 | 2 | 0 | 2 | ¥3.00 | 22.8 s |
| 立创·梁山派开发板/立创·梁山派开发板.eprj3 | 85 | 133 | 2 | 85 | 18 | 8 | 0 | 46 | ¥27.00 | 30.2 s |

| 合计 | 347 | 342 | - | 367 | 39 | 68 | 0 | 78 | ¥51.00 | 215.6 s |

## 逐工程明细

### GD32E230_copy+(1)_copy_copy/GD32E230_copy+(1)_copy_copy.eprj3

- 路径：`_test\real-boards\GD32E230_copy+(1)_copy_copy\GD32E230_copy+(1)_copy_copy.eprj3`
- 结论：不通过 · 错误 9 · 警告 18 · 提示 0
- 规模：器件 65 · 网络 70 · 图页 2 · PCB 器件 57
- BOM：扩展库/未知库 12 · 缺参数值 0 · 可平替预计省换料费 ¥3.00
- ECO dry-run 方案：1 个补丁（set-lcsc）
- 耗时：总计 36.5 s（体检 36.5 s，方案 0.0 s）
- 报告（如需）：`npx tsx src/cli/inspect.ts --project "_test\real-boards\GD32E230_copy+(1)_copy_copy\GD32E230_copy+(1)_copy_copy.eprj3"`；方案：`npx tsx src/cli/copilot.ts --project "_test\real-boards\GD32E230_copy+(1)_copy_copy\GD32E230_copy+(1)_copy_copy.eprj3" --dry-run --no-ai`

### demo-faulty/示例工程_故障样本.eprj3

- 路径：`_test\real-boards\demo-faulty\示例工程_故障样本.eprj3`
- 结论：不通过 · 错误 5 · 警告 11 · 提示 0
- 规模：器件 32 · 网络 16 · 图页 1 · PCB 器件 33
- BOM：扩展库/未知库 31 · 缺参数值 1 · 可平替预计省换料费 ¥0.00
- ECO dry-run 方案：1 个补丁（set-value）
- 耗时：总计 29.3 s（体检 29.3 s，方案 0.0 s）
- 报告（如需）：`npx tsx src/cli/inspect.ts --project "_test\real-boards\demo-faulty\示例工程_故障样本.eprj3"`；方案：`npx tsx src/cli/copilot.ts --project "_test\real-boards\demo-faulty\示例工程_故障样本.eprj3" --dry-run --no-ai`

### demo/示例工程_快速入门.eprj3

- 路径：`_test\real-boards\demo\示例工程_快速入门.eprj3`
- 结论：不通过 · 错误 1 · 警告 8 · 提示 0
- 规模：器件 33 · 网络 16 · 图页 1 · PCB 器件 33
- BOM：扩展库/未知库 32 · 缺参数值 0 · 可平替预计省换料费 ¥0.00
- ECO dry-run 方案：0 个补丁
- 耗时：总计 20.8 s（体检 20.8 s，方案 0.0 s）
- 报告（如需）：`npx tsx src/cli/inspect.ts --project "_test\real-boards\demo\示例工程_快速入门.eprj3"`；方案：`npx tsx src/cli/copilot.ts --project "_test\real-boards\demo\示例工程_快速入门.eprj3" --dry-run --no-ai`

### multipage/示例工程_快速入门.eprj3

- 路径：`_test\real-boards\multipage\示例工程_快速入门.eprj3`
- 结论：不通过 · 错误 1 · 警告 8 · 提示 0
- 规模：器件 33 · 网络 16 · 图页 2 · PCB 器件 33
- BOM：扩展库/未知库 32 · 缺参数值 0 · 可平替预计省换料费 ¥0.00
- ECO dry-run 方案：0 个补丁
- 耗时：总计 25.8 s（体检 25.8 s，方案 0.0 s）
- 报告（如需）：`npx tsx src/cli/inspect.ts --project "_test\real-boards\multipage\示例工程_快速入门.eprj3"`；方案：`npx tsx src/cli/copilot.ts --project "_test\real-boards\multipage\示例工程_快速入门.eprj3" --dry-run --no-ai`

### protocol-fixture/示例工程_快速入门.eprj3

- 路径：`_test\real-boards\protocol-fixture\示例工程_快速入门.eprj3`
- 结论：不通过 · 错误 4 · 警告 7 · 提示 0
- 规模：器件 6 · 网络 6 · 图页 1 · PCB 器件 33
- BOM：扩展库/未知库 6 · 缺参数值 1 · 可平替预计省换料费 ¥3.00
- ECO dry-run 方案：4 个补丁（set-value, set-lcsc, add-cc-pulldown, add-i2c-pullup）
- 耗时：总计 23.0 s（体检 23.0 s，方案 0.0 s）
- 报告（如需）：`npx tsx src/cli/inspect.ts --project "_test\real-boards\protocol-fixture\示例工程_快速入门.eprj3"`；方案：`npx tsx src/cli/copilot.ts --project "_test\real-boards\protocol-fixture\示例工程_快速入门.eprj3" --dry-run --no-ai`

### stm32fc6r8_copy/stm32fc6r8_copy.eprj3

- 路径：`_test\real-boards\stm32fc6r8_copy\stm32fc6r8_copy.eprj3`
- 结论：不通过 · 错误 1 · 警告 6 · 提示 0
- 规模：器件 58 · 网络 70 · 图页 1 · PCB 器件 58
- BOM：扩展库/未知库 24 · 缺参数值 0 · 可平替预计省换料费 ¥15.00
- ECO dry-run 方案：24 个补丁（set-lcsc）
- 耗时：总计 27.2 s（体检 27.2 s，方案 0.0 s）
- 报告（如需）：`npx tsx src/cli/inspect.ts --project "_test\real-boards\stm32fc6r8_copy\stm32fc6r8_copy.eprj3"`；方案：`npx tsx src/cli/copilot.ts --project "_test\real-boards\stm32fc6r8_copy\stm32fc6r8_copy.eprj3" --dry-run --no-ai`

### 多路直流稳压电源板-V1.0.0-20261122_copy_copy/多路直流稳压电源板-V1.0.0-20261122_copy_copy.eprj3

- 路径：`_test\real-boards\多路直流稳压电源板-V1.0.0-20261122_copy_copy\多路直流稳压电源板-V1.0.0-20261122_copy_copy.eprj3`
- 结论：有警告（建议核对） · 错误 0 · 警告 2 · 提示 0
- 规模：器件 35 · 网络 15 · 图页 1 · PCB 器件 35
- BOM：扩展库/未知库 24 · 缺参数值 0 · 可平替预计省换料费 ¥3.00
- ECO dry-run 方案：2 个补丁（set-lcsc）
- 耗时：总计 22.8 s（体检 22.8 s，方案 0.0 s）
- 报告（如需）：`npx tsx src/cli/inspect.ts --project "_test\real-boards\多路直流稳压电源板-V1.0.0-20261122_copy_copy\多路直流稳压电源板-V1.0.0-20261122_copy_copy.eprj3"`；方案：`npx tsx src/cli/copilot.ts --project "_test\real-boards\多路直流稳压电源板-V1.0.0-20261122_copy_copy\多路直流稳压电源板-V1.0.0-20261122_copy_copy.eprj3" --dry-run --no-ai`

### 立创·梁山派开发板/立创·梁山派开发板.eprj3

- 路径：`_test\real-boards\立创·梁山派开发板\立创·梁山派开发板.eprj3`
- 结论：不通过 · 错误 18 · 警告 8 · 提示 0
- 规模：器件 85 · 网络 133 · 图页 2 · PCB 器件 85
- BOM：扩展库/未知库 75 · 缺参数值 0 · 可平替预计省换料费 ¥27.00
- ECO dry-run 方案：46 个补丁（set-lcsc, add-i2c-pullup）
- 耗时：总计 30.2 s（体检 30.2 s，方案 0.0 s）
- 报告（如需）：`npx tsx src/cli/inspect.ts --project "_test\real-boards\立创·梁山派开发板\立创·梁山派开发板.eprj3"`；方案：`npx tsx src/cli/copilot.ts --project "_test\real-boards\立创·梁山派开发板\立创·梁山派开发板.eprj3" --dry-run --no-ai`

## 口径说明

- “预计节省换料费”= 可平替为嘉立创基础库的唯一扩展物料数 × 单次换料费估算（字典 `data/jlc-basic-parts.json` 中 `assumptions.smtChangeoverFeePerPart`），仅估算 SMT 换料费，不含物料差价/税费/运费，实际以嘉立创下单页为准。
- “耗时”包含 Node 侧调用官方 CLI 打开/提取/关闭会话的全部墙钟时间；同一台机器、同一 CLI 版本下才有可比性。
- “可执行 ECO”为 buildEcoPlan 生成的补丁数（含补值、平替立创编号、补 CC 下拉/I2C 上拉等电路修复），仅计划输出，不应用到工程。
- “错误/警告”是工具规则和官方 DRC 的检查结果，不是对工程功能或质量的判定；开源工程也可能存在原理图/PCB 网表未同步、DRC 间距未清理等情况，I2C 上拉、去耦距离等启发式规则也可能把板外/模块上的设计当成缺项，需结合原理图人工复核。
- 失败工程不会中断批处理，错误原因见上方明细。
