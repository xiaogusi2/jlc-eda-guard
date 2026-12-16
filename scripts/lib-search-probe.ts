/**
 * 一次性探针：搜索系统库里的 Type-C 连接器、MCU、电阻、电源符号，
 * 确认 lib_Device.search 的返回内容与可用器件名。
 */
import { LcedaClient, toCliPath } from "../src/eda-bridge/client.js";
import { resolve } from "node:path";

const project = resolve("_test/demo/示例工程_快速入门.eprj3");
const client = new LcedaClient({ workDir: resolve("data/tmp") });

const code = `
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 240; i++) {
  const st = await eda.dmt_Project.getReadyState();
  if (st && st.ready) break;
  await sleep(250);
}
await sleep(2500);
const out = {};
const queries = ["TYPE-C", "USB Type-C", "STM32F103C8T6", "STM32F103", "5.1k 0402", "10k 0402", "GND", "VCC"];
for (const q of queries) {
  try {
    const list = await eda.lib_Device.search(q, undefined, undefined, undefined, 4, 1);
    out[q] = (list || []).map((d) => ({
      name: d.name, uuid: d.uuid, libraryUuid: d.libraryUuid,
      symbol: d.symbol, footprint: d.footprint,
      supplier: d.otherProperty && d.otherProperty["Supplier Part"],
      desc: d.description,
    }));
  } catch (e) {
    out[q] = "ERR: " + String(e && e.message || e);
  }
}
return out;
`;

await client.withSession(project, async (session) => {
  const out = await client.invoke<Record<string, unknown>>(session, code, { tag: "libsearch" });
  console.log(JSON.stringify(out, null, 2));
}, { timeoutMs: 180000 });
