// cu18 step 4: read-only ledger timeline of Claude use around 19 Dec 16:46Z (Kheira's own node.exe, node:sqlite readOnly). No prompt text is printed.
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync("C:/ProgramData/Trellis/core/ledger.db", { readOnly: true });
const q = (sql, ...a) => db.prepare(sql).all(...a);
console.log("== usage rows with a claude model, by hour (UTC), 18 Dec .. 21 Dec");
const us = q("select ts, cast(payload_ct as text) p from events where kind='usage' and ts >= '2026-12-17' and cast(payload_ct as text) like '%claude%' order by seq");
const byHour = {};
for (const r of us) { let j; try { j = JSON.parse(r.p); } catch { continue; } const h = r.ts.slice(0, 13); const k = `${h} ${j.agent_id ?? j.agent ?? "?"} ${j.model ?? j.model_id ?? "?"}`; byHour[k] = (byHour[k] ?? 0) + 1; }
for (const [k, n] of Object.entries(byHour)) console.log(k, n);
console.log("== last 3 and first 3 claude usage rows 19 Dec");
const d19 = us.filter((r) => r.ts.startsWith("2026-12-19"));
for (const r of [...d19.slice(0, 2), ...d19.slice(-3)]) { const j = JSON.parse(r.p); console.log(r.ts.slice(0, 23), JSON.stringify({ agent: j.agent_id ?? j.agent, model: j.model, in: j.tokens_in ?? j.input_tokens, out: j.tokens_out ?? j.output_tokens })); }
console.log("== turn_outcome failed with tokens 0, 19 Dec 15:00 .. 20 Dec 00:00 (agent, ts)");
for (const r of q("select ts, cast(payload_ct as text) p from events where kind='turn_outcome' and ts >= '2026-12-19T15:00' and ts < '2026-12-20T00:00' order by seq")) { const j = JSON.parse(r.p); if (j.result !== "ok" && j.result !== "success") console.log(r.ts.slice(0, 23), j.agent_id, j.result, "tokens_in", j.tokens_in); }
console.log("== tool_call names that are skills_list/skill_view/skill_manage in the 19 Dec 12:00-17:59 window: count by tool");
const tc = {};
for (const r of q("select cast(payload_ct as text) p from events where kind='tool_call' and ts >= '2026-12-19T12:00' and ts < '2026-12-19T18:00'")) { try { const t = JSON.parse(r.p).tool; if (/^skill/.test(t)) tc[t] = (tc[t] ?? 0) + 1; } catch {} }
console.log(JSON.stringify(tc));
console.log("== keys of one usage row:", us.length ? Object.keys(JSON.parse(us[0].p)).join(",") : "none");
