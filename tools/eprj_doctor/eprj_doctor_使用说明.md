# eprj_doctor.py · 嘉立创EDA专业版工程体检 / ECO / BOM 工具

一个单文件、零第三方依赖的命令行工具，直接读 `.eprj3` 工程目录里的行式 JSON 源文件
（`sch/**/*.esch2`、`pcb/**/*.epcb2`），做三件事：**审图排雷（audit）**、**原理图↔PCB 网络/器件 ECO（eco）**、
**BOM 归并与降本建议（bom）**。

为什么要有它：嘉立创专业版的工程是「一行一条记录、`head||payload`、多 DOCHEAD 文档流」，
官方编辑器能打开，但出问题（网络漂移、位号重复、悬空脚、无料号、格式被改坏）时**不会主动告诉你**。
本工具把这些检查变成可脚本化、可进 CI 的一次性命令。

---

## 1. 环境

| 项目 | 说明 |
|---|---|
| Python | 3.8+，只用标准库（无 pip 安装） |
| 支持格式 | **只支持专业版 `.eprj3` 文件夹**（含 `sch/`、`pcb/`） |
| 不支持 | 旧版单文件 `.eprj` / `.eprj2`（会明确提示，不会瞎猜） |
| 可选 | 装了嘉立创EDA 客户端时，`--cli` 可调用官方 `format validate` 做 schema 交叉校验 |

使用本机任意 Python 3.8+ 解释器即可（`python eprj_doctor.py ...`）。

---

## 2. 三个动作

```bat
:: ① 体检
python eprj_doctor.py audit  "D:\工程\我的板.eprj3"
python eprj_doctor.py audit  "D:\工程\我的板.eprj3" --cli        &:: 加官方 schema 校验
python eprj_doctor.py audit  "D:\工程\我的板.eprj3" --json out.json

:: ② ECO（默认只预览，--apply 才写盘，自动备份）
python eprj_doctor.py eco    "D:\工程\我的板.eprj3"                       &:: 原理图→PCB 网络漂移比对
python eprj_doctor.py eco    "D:\工程\我的板.eprj3" --apply               &:: 把 PCB 焊盘网络改回与原理图一致
python eprj_doctor.py eco    "D:\工程\我的板.eprj3" --des R3 --value 220k --apply
python eprj_doctor.py eco    "D:\工程\我的板.eprj3" --net-from VCC_IN --net-to VBUS --apply

:: ③ BOM
python eprj_doctor.py bom    "D:\工程\我的板.eprj3" --csv bom.csv
```

参数也可以直接指向工程文件夹或里面的清单文件，两种写法等价：

```bat
python eprj_doctor.py audit "D:\工程\我的板.eprj3\我的板.eprj3"
python eprj_doctor.py audit "D:\工程\我的板.eprj3"
```

### 常用参数

| 参数 | 作用 |
|---|---|
| `--apply` | 真正写盘；不加只打印将要改什么。写盘前对每个文件生成 `<文件名>.bak.<时间戳>` |
| `--des R3 --value 220k` | 改器件值（同时改原理图 Value 和 PCB 里的值，保持一致） |
| `--net-from A --net-to B` | 全工程网络改名：原理图 NET / Global Net Name / 电源口 Name + PCB 焊盘网络 / 走线 / 泪滴 / 网络定义 / DRC 规则引用 |
| `--csv bom.csv` | BOM 导出，按 LCSC 料号归并，附「合并下单 / 改封装 / 缺料号」建议 |
| `--cli` | 调 `format validate` 做官方 schema 校验（需能找到 `lceda-pro.exe`，或用环境变量 `LCEDA_CLI` 指定） |
| `--json` | 机器可读输出（接 CI） |
| `--no-routing-check` | 跳过 PCB 网络统计 |

---

## 3. 检查项（audit 规则表）

| 代码 | 级别 | 含义 |
|---|---|---|
| `A-FMT` | ERROR | 某行载荷不是合法 JSON（文件被截断/手改坏） |
| `A-NOPAGE` | WARN | 文件里有记录但没有图页/PCB 文档，疑似截断 |
| `A-DUP` | ERROR | 位号重复（两处都叫 R3） |
| `A-NODES` | WARN | 元件没有位号 |
| `A-1PIN` | WARN | 网络只有 1 个引脚（画了一半的线） |
| `A-FLOAT` | WARN | 引脚悬空 |
| `A-CONF` | ERROR | 同一网络有多个名字（真短路或改名没改干净） |
| `A-SHORT` | ERROR | 不同网络被导线连通 |
| `A-PCB-MISS` | ERROR | 原理图有、PCB 没有的位号 |
| `A-PCB-EXTRA` | WARN | PCB 有、原理图没有的位号 |
| `A-NETDRIFT` | WARN | 焊盘网络与原理图不一致（用 `eco` 看明细） |
| `A-NOLCSC` | WARN | 没有立创料号，下单会漏 |
| `A-NOVAL` | WARN | 没有值也没有器件名 |
| `A-SCHEMA` | INFO/ERROR | 官方 `format validate` 的 schema 抱怨；`snapXSize/snapYSize/source` 这类在官方示例里同样存在，降级为 INFO |
| `A-CLI` | WARN | 找不到或调不动 `lceda-pro.exe` |

---

## 4. 安全保证（写盘行为）

1. **默认只读**：不加 `--apply` 不会碰文件。
2. **写入前必备份**：`xxx.esch2.bak.20261210171707404406`，可与原文件逐字节对比回滚。
3. **只改目标字段**：用字符串级替换（`"netName":"VCC_IN"` → `"netName":"VBUS"`），其余字节一个不动，
   不做「解析成对象再整体序列化」——那会重排字段、改写数字精度，是改坏工程最常见的原因。
4. **编码无损**：`utf-8 + surrogateescape`，读进来写回去字节一致；顺带处理别的工具留下的 UTF-8 BOM。

---

## 5. 实测证据（本机 2026-12-10 用官方示例工程跑的）

| 测试 | 结果 |
|---|---|
| 原工程 audit | `ERROR 0 / WARN 7`（7 条是 U3 TL072 第二路未用 + 一个无名元件，属真实问题） |
| 原工程 `eco --apply`（改 R3=220k） | 1 处，写回后 audit 仍为 0 ERROR |
| 原工程 `eco --net-from VCC_IN --net-to VBUS --apply` | 36 处（原理图 6 + PCB 30），**VCC_IN 文本残留 0** |
| 改完再跑 `eco` 漂移比对 | 「两边网络完全一致，无需 ECO」 |
| 改完官方 `format validate` | 39 error / 1 info，与原文件**逐项一致**（全是官方自家文件的 schema 严格性抱怨，非本次改写引入） |
| 坏文件测试（人为改坏 1 行） | `A-FMT` ERROR + `A-NOPAGE` WARN，不崩溃 |
| 旧版 `.eprj2` / 空目录 / 不存在路径 | 各自给出明确提示，不崩溃 |

---

## 6. 已知限制

- **只支持 `.eprj3`**。旧版 `.eprj` / `.eprj2` 是另一种容器，未实现。
- **PCB 源 API 仍是 alpha 性质**：只保证了「读网络、改焊盘网络、改走线网络名」这几条路径，
  铺铜/异形焊盘等复杂对象的网络名未逐一覆盖。
- **CLI 路径会随客户端更新变化**（本机现在是 `E:\CloudDownloads\lceda-pro\lceda-pro.exe`）。
  工具会自动找（环境变量 → PATH → 常见目录），找不到时 `--cli` 只给 WARN，不影响其它功能。
- **CLI 单实例**：客户端开着时多个 CLI 调用会排队；偶发卡住时结束残留的 `lceda-pro.exe` 子进程即可。
- 官方的 `format validate` 自身对自家示例文件也报 39 条 `SCHEMA_REQUIRED`（`snapXSize/snapYSize/source`），
  所以工具对这几类降级成 INFO，避免刷屏掩盖真问题。

---

## 7. 常见报错

| 现象 | 原因 / 处理 |
|---|---|
| `The system cannot find the path specified.` | `lceda-pro.exe` 路径变了；用 `LCEDA_CLI` 指定，或让工具自动扫描 |
| `EPERM ... LCEDA-Pro\logs` | 客户端被沙箱/杀软挡住写用户目录；给它完整访问权限 |
| `这是旧版单文件工程` | 传了 `.eprj2`；请在编辑器里另存为专业版工程 |
| `工程目录里…没有源文件` | 传错目录，或工程还没画原理图 |
