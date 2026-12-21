// cu18 step 4d: read-only. Start/upgrade/install/restart/sign-in rows in the ledger, 17-21 Dec, and the kinds seen 19 Dec 16:30-16:50Z. No prompt text.
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync("C:/ProgramData/Trellis/core/ledger.db", { readOnly: true });
const q = (sql, ...a) => db.prepare(sql).all(...a);
console.log("== kinds 19 Dec 16:30-16:50Z");
const k = {}; for (const r of q("select kind from events where ts >= '2026-12-19T16:30' and ts < '2026-12-19T16:50'")) k[r.kind] = (k[r.kind] ?? 0) + 1; console.log(JSON.stringify(k));
console.log("== rows whose kind looks like start/upgrade/install/restart/signin/claude (17-21 Dec): ts kind payload(cut 160)");
for (const r of q("select ts, kind, cast(payload_ct as text) p from events where ts >= '2026-12-17' and (kind like '%start%' or kind like '%upgrade%' or kind like '%install%' or kind like '%restart%' or kind like '%signin%' or kind like '%sign_in%' or kind like '%claude%' or kind like '%boot%' or kind like '%stage%') order by seq limit 60")) console.log(r.ts.slice(0, 23), r.kind, r.p.slice(0, 160));
