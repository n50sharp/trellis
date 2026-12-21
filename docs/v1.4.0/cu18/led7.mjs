// cu18 step 4e: read-only. release.* / slot / probation rows 19 Dec 10:00 - 20 Dec 00:00Z (ts kind, payload cut 200). No prompt text.
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync("C:/ProgramData/Trellis/core/ledger.db", { readOnly: true });
for (const r of db.prepare("select ts, kind, cast(payload_ct as text) p from events where ts >= '2026-12-19T10:00' and ts < '2026-12-20T04:00' and (kind like 'release%' or kind like 'slot%' or kind like 'node.%' or kind like 'proc.%' or kind like 'aux%' or kind like 'lkg%' or kind like 'probation%') order by seq").all()) console.log(r.ts.slice(0, 23), r.kind, r.p.slice(0, 200));
