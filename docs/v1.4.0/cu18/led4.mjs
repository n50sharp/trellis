// cu18 step 4b: read-only. Which model/provider answered each usage row 19 Dec 16:30-17:00Z, and usage rows per day and model, 18-21 Dec. No prompt text.
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync("C:/ProgramData/Trellis/core/ledger.db", { readOnly: true });
const q = (sql, ...a) => db.prepare(sql).all(...a);
console.log("== usage rows 19 Dec 16:38-16:56Z: ts provider model billed");
for (const r of q("select ts, cast(payload_ct as text) p from events where kind='usage' and ts >= '2026-12-19T16:38' and ts < '2026-12-19T16:56' order by seq")) { const j = JSON.parse(r.p); console.log(r.ts.slice(11, 23), j.provider, j.model, j.lane, "in", j.input, "billed", j.billed); }
console.log("== usage rows per day, provider, model (18-21 Dec)");
const m = {};
for (const r of q("select ts, cast(payload_ct as text) p from events where kind='usage' and ts >= '2026-12-18' order by seq")) { const j = JSON.parse(r.p); const k = `${r.ts.slice(0, 10)} ${j.provider} ${j.model}`; m[k] = (m[k] ?? 0) + 1; }
for (const [k, n] of Object.entries(m)) console.log(k, n);
