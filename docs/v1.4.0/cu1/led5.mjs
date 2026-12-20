import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync("C:/Users/<owner-user>/cu1-scratch/ledger.db", { readOnly: true });
const txt = (r) => Buffer.from(r.payload_ct).toString("utf8");
const calls = db.prepare("select seq, ts, payload_ct from events where kind='tool_call' and cast(payload_ct as text) like '%\"tool\":\"vision_analyze\"%' order by seq").all();
for (const c of calls) {
  const p = JSON.parse(txt(c));
  const img = String(p.args?.image ?? p.args?.pane_id ?? "").slice(0, 40);
  const res = db.prepare("select seq, payload_ct from events where kind='tool_result' and seq > ? and seq < ? and cast(payload_ct as text) like ? order by seq limit 1").get(c.seq, c.seq + 400, `%${p.tool_call_id}%`);
  let ok = "?", note = "";
  if (res) { const r = JSON.parse(txt(res)); ok = String(r.ok); const t = r.content?.[0]?.text ?? ""; note = r.ok ? `ok len=${t.length}` : t.slice(0, 110); }
  console.log(`${c.seq} ${c.ts.slice(0,19)} image=${img} ok=${ok} ${note}`);
}
