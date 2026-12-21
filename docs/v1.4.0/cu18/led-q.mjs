// cu18: read-only ledger query (Kheira's own node.exe, node:sqlite readOnly). argv[2]=since ISO, argv[3]=until ISO. Prints kinds of rows with model/outcome info, payload clipped; no token.
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync("C:/ProgramData/Trellis/core/ledger.db", { readOnly: true });
const [since, until] = [process.argv[2], process.argv[3] ?? "9999"];
const rows = db.prepare("select seq, ts, kind, cast(payload_ct as text) p from events where ts >= ? and ts < ? order by seq").all(since, until);
const keep = new Set(process.argv[4] ? process.argv[4].split(",") : ["turn_outcome", "usage", "model_call", "llm_call", "turn_start", "error"]);
const kinds = {};
for (const r of rows) { kinds[r.kind] = (kinds[r.kind] ?? 0) + 1; }
console.log("KINDS", JSON.stringify(kinds));
for (const r of rows) if (keep.has(r.kind)) console.log(r.seq, r.ts.slice(0, 23), r.kind, r.p.slice(0, 600));
