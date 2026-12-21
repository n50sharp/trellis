// cu18 step 4c: read-only. skill_* tool calls and the agent that made them, 19 Dec 12:00-17:59Z; turn outcomes per agent 16:40-16:48Z. No prompt text.
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync("C:/ProgramData/Trellis/core/ledger.db", { readOnly: true });
const q = (sql, ...a) => db.prepare(sql).all(...a);
console.log("== skill tool calls 19 Dec 12:00-18:00Z");
for (const r of q("select ts, cast(payload_ct as text) p from events where kind='tool_call' and ts >= '2026-12-19T12:00' and ts < '2026-12-19T18:00' order by seq")) { const j = JSON.parse(r.p); if (/^skill/.test(j.tool)) console.log(r.ts.slice(11, 23), j.agent_id ?? "?", j.tool); }
console.log("== turn_outcome 16:40-16:48Z: ts agent result tokens_in");
for (const r of q("select ts, cast(payload_ct as text) p from events where kind='turn_outcome' and ts >= '2026-12-19T16:40' and ts < '2026-12-19T16:48' order by seq")) { const j = JSON.parse(r.p); console.log(r.ts.slice(11, 23), j.agent_id, j.result, j.tokens_in, "steps", j.steps); }
