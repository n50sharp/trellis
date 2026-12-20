import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync("C:/Users/<owner-user>/cu1-scratch/ledger.db", { readOnly: true });
const txt = (r) => Buffer.from(r.payload_ct).toString("utf8");
for (const id of ["chatcmpl-tool-9cedaeeb2dc3dd18","chatcmpl-tool-a4b3b0bd5ef9b3d6"]) {
  const r = db.prepare("select seq, ts, payload_ct from events where kind='tool_result' and cast(payload_ct as text) like ?").get(`%${id}%`);
  console.log(r.seq, r.ts, txt(r).slice(0, 900));
}
// when did the image-capable model appear? first successful (non-"No model") vision_analyze answer and the config upgrade rows around 19 Dec
console.log(JSON.stringify(db.prepare("select seq, ts, kind, substr(cast(payload_ct as text),1,200) p from events where kind in ('config_changed','model_table_upgrade','models_reloaded','model_reload') and ts > '2026-12-19' order by seq limit 10").all()));
