# 本地样本工程（不入库）

`_test/` 下存放的是本机使用的嘉立创 EDA 专业版 `.eprj3` 示例工程 / 开源板工程副本（约 200MB），
包含第三方工程和修复过程中的工作副本，**不随 GitHub 仓库发布**。

## 如何准备

- 官方示例工程：在嘉立创 EDA 专业版（v4.1.70+）中打开示例工程，导出/另存到 `_test/demo/`，
  保证目录名与 `.eprj3` 文件名一致（例如 `_test/demo/示例工程_快速入门.eprj3`）。
- `_test/demo-faulty/`：运行 `npm run fixtures:inject`（在示例工程副本上注入故障，不动原样本）。
- `_test/protocol-fixture/`：由 `scripts/build-protocol-fixture.ts` 基于示例工程生成（需要本机 EDA CLI）。
- `_test/real-boards/`：自行收集真实开源板工程；`npm run benchmark` 需要它，`npm test` 不需要。

根目录 README 的快速开始命令使用上述路径；没有样本工程时把 `--project` 换成你自己的 `.eprj3` 即可。
请勿把含个人或商业敏感信息的工程提交到公开仓库。
