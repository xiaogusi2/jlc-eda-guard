# Phase 0 基线（2026-12-10 实测，非推测）

> 所有命令与 API 均在本机客户端上真实执行并带输出证据。权威顺序：
> 已安装客户端的 `--help` / `doc api` / `doc format` > 客户端自带 `docs/` > GitHub 文档 > 任何记忆。

## 1. 机器与工具链

| 项 | 实测值 |
| --- | --- |
| Node.js | v26.14.0 |
| npm | 11.21.3 |
| git | 2.56.0.windows.2 |
| 操作系统 | Windows（PowerShell 7 / pwsh） |
| 工作区 | `<repo>` |

## 2. 客户端与 CLI

- 唯一可用安装：`E:/CloudDownloads/lceda-pro/lceda-pro.exe`
- 版本头：`JLCEDA Pro 4.1.128.eafc08c8`（≥ 4.1.70，满足 CLI 要求）
- **PATH 里的 `lceda-pro` 是陈旧项**：指向 `D:\lceda-pro`，该目录已不存在，直接调用会 CommandNotFound。
  因此代码里用绝对路径（`LCEDA_CLI` 环境变量可覆盖）。
- 桥接自检 `doctor`：
  ```json
  {"endpoint":"JLCEDAPro61a9ae7d","connected":true,"bridgeVersion":"4.1.128.eafc08c8","versionMatch":true,"resultChannel":true}
  ```
- 运行模式 `mode query`：`HALF_OFFLINE`（`isHalfOfflineMode()` 在编辑器内同样返回 `true`）

## 3. 命令面（`lceda-pro --help` 真实输出）

```
activate / open / stop / doctor
session { list, close, abort }
mode    { switch, query }
invoke
functions
doc     { api, external, format }
format  { validate }
--mcp stdio|http
```

要点：

- **没有** `drc` / `screenshot` / `bom` 之类的专用子命令；DRC、截图、导出都走 `invoke` + 编辑器 API。
- `format validate` 是写 `.esch2/.epcb2/.epan2` 前的格式校验器（结构、JSON、文档头、必填字段、交叉引用），
  后续 ECO/BOM 写盘前必须先跑它。
- 每条命令返回统一 envelope：`{ ok, value }` 或 `{ ok, error: { code, message, cause } }`。

## 4. 三个必知坑（都实测踩过）

1. **PowerShell 抓不到 stdout**：`$x = & lceda-pro --help` 与 `> out.txt` 都得到空。
   管道 `| Out-String` 可以。Node 里 `spawn` + `pipe` 直接读，最稳。
2. **`invoke` 的 `ok:true` 只代表 JS 跑完了**：业务失败要在 JS 里 `throw`，
   CLI 才会返回 `ok:false` + `EXECUTION_ERROR`。
3. **`--code` 有 Windows 命令行长度限制（~32KB）**：长源码必须 `--code-file`。
   本项目统一用 `--code-file`（写到 `data/tmp/`）。

## 5. 打开工程（实测）

```shell
lceda-pro open --path "_test/demo/示例工程_快速入门.eprj3" --headless true
# → {"sessionId":"c8fc3080-...","renderId":5,"path":"...","headless":true}
```

- `--path` 传 **.eprj3 工程文件**（不是目录）；文件夹化工程与编辑器双向同步。
- `--headless true` 不开窗口；不开 headless 会弹 GUI。
- **打开是异步的**：`open` 返回后立刻 `invoke`，`dmt_Project.getCurrentProjectInfo()` 会返回
  `undefined`（首次实测即因此失败）。必须轮询等待：

```javascript
const deadline = Date.now() + 60000;
let project;
while (Date.now() < deadline) {
  try { await eda.dmt_Project.waitForReady(); } catch (e) {}
  project = await eda.dmt_Project.getCurrentProjectInfo();
  if (project) break;
  await new Promise(r => setTimeout(r, 250));
}
if (!project) throw new Error("PROJECT_NOT_OPEN");
```

- 关闭会话：`lceda-pro session close --session <id> --destroy`。
  自己创建的会话一定关；`origin:user` 的窗口不要动。

## 6. 编辑器内执行 JS（实测）

```shell
lceda-pro invoke --session <id> --code-file "C:/.../probe-invoke.js" --timeout 120000
```

- 源码是 async 函数体，`return` 值即 `value`；`__CLI__.args` 接收 `--args` 的 JSON 对象。
- 探针脚本：`src/eda-bridge/probe.ts`（`npm run build && node dist/eda-bridge/probe.js`）。

## 7. 读取工程/器件（实测结果）

样本工程 `_test/demo/示例工程_快速入门.eprj3`（文件夹化工程）：

- `friendlyName` = `示例工程_快速入门`，`uuid` = `c50ac744...`，`itemType` = `Project`
- 文档：1 个 `Board`（波形变换电路）
- 原理图图页：`P1`（uuid `1a9f744c...`）
- `sch_PrimitiveComponent.getAll("part", true)` → **34 个器件**（须先 `openDocument(page.uuid)`;
  未打开图页时该 API 直接报 `DOCUMENT_NOT_ACTIVE`）
- 注意：文件里 `"type":"COMPONENT"` 记录有 58 条，含网络标识/端口等非 part 图元，
  **不要把行数当器件数**；以编辑器 `type=part` 的计数为准。

## 8. 运行 DRC（实测通过）

```javascript
// 前置：openDocument(page.uuid) + waitForDocumentReady
await eda.sch_Document.waitForAllDocsConsistent(30000).catch(() => false);
const violations = await eda.sch_Drc.check(true, false, true); // strict, no UI, verbose → 数组
```

P1 实测结果：4 条违规，全部为 `FLAGTONET` 级别 `warn`（网络标识未连到网络），
例如 `{"type":"warn","rule":"FLAGTONET","primitives":[{"primitiveId":"e4580","name":"VCC_IN($1I4580)"}]}`。

- 布尔模式 `check(strict, false, false)`：`strict=true` 时 **warn 也算不通过**，
  所以"零 error 却返回 false"是预期行为，工程上要区分 error/warning 就必须用详细模式。
- PCB 侧另有 `eda.pcb_Drc.check` / `getDrcResult` / `checkDetailed`（本次未用）。

## 9. 截图 / 导出 PNG（实测通过）

```javascript
const png = await eda.sch_ManufactureData.getPngFile({ fileName: "p1.png" });
await eda.sys_FileSystem.saveFileToFileSystem("data/tmp/probe-p1.png", png);
```

实测产物：`data/tmp/probe-p1.png`，1676 × 1191 px，715,976 bytes，内容为完整图页（含标题栏）。

- `saveFileToFileSystem(uri, fileData, fileName?)`：uri 以 `/` 结尾视为目录；
  **不创建目录**，父目录须已存在；CLI `open` 启动的会话不受路径白名单限制。
- 多图页时 `getPngFile` 返回 ZIP 而不是单张 PNG，不能用返回名推断格式。

## 10. `.eprj3` 样本目录结构（`_test/demo/`）

```
示例工程_快速入门.eprj3           1361 B  工程索引/元数据（JSON，含 config 字段里的 DOCHEAD/META）
pcb/pcb.epcb2                    4.5 MB  PCB 源数据（每行一条 JSON 记录）
sch/波形产生与变换/p1.esch2        1.18 MB 原理图图页源数据（4334 行，58 COMPONENT / 26 PART）
sch/波形产生与变换/波形产生与变换.ecfg   430 B  该原理图的设计规则与配置（DOCHEAD + META）
```

- 记录格式：每行 `{"type":"...","ticket":N,...}||{...} |`，`type` 取值：
  `DOCHEAD / META / COMPONENT / PART / ATTR / WIRE / NETLABEL / PORT / TEXT / OBJ / LAYER / PAD / PIN / POLY / FILL / LINE / CANVAS / ELE_PLACEHOLDER` 等。
- 无独立工程库；`.evar`（装配变量）本样本不存在。

## 11. 官方资料

- CLI 说明：<https://github.com/easyeda/easyeda-client-cli>（本机自带 `docs/cli-for-ai.md`、`docs/easyeda-cli.md` 同版本，优先读它）
- eprj3 格式：<https://github.com/easyeda/easyeda-eprj3-format>（本机自带 `docs/easyeda-format.md`；在线版明确"不实时维护，勿作依据"）
- 格式权威查询：`lceda-pro doc format` / `lceda-pro doc format --search <kw>` / `--class-name <Type>`
- API 权威查询：`lceda-pro doc api --search <kw>` / `--class-name <Class>` / `--method-name <m>`
