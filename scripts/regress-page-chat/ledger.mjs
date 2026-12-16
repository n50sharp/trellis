// K48 page-chat regression: READ-ONLY ledger probe, run on the node with its own node.exe (remote.sh sends it as a data: URL,
// no file is copied). Payloads stay encrypted; only seq/ts/kind/agent/turn and payload sizes are read.
//   last <session>        -> {"turn_id", "events_all", "since_compaction"} for the session's newest turn
//   turns <turn_id>...    -> one JSON line per turn: {"turn_id", "session_id", "events": [[seq, ts, kind, agent, turn_id, len], ...]}
//                            (the turn's events plus the unscoped rows in its seq window, like k33-tl.mjs)
import { DatabaseSync } from "node:sqlite";

const args = process.argv.slice(2);
const db = new DatabaseSync(process.env.REGRESS_LEDGER ?? "C:/ProgramData/Trellis/core/ledger.db", { readOnly: true });
const [mode, ...rest] = args;
if (mode === "last") {
  const sid = rest[0];
  const K = `kind IN ('user_msg','assistant_msg','tool_result','tool_call')`;
  const all = db.prepare(`SELECT count(*) n FROM events WHERE session_id=? AND ${K}`).get(sid);
  const lc = db.prepare(`SELECT coalesce(max(seq),0) s FROM events WHERE session_id=? AND kind='compaction'`).get(sid);
  const since = db.prepare(`SELECT count(*) n FROM events WHERE session_id=? AND seq>? AND ${K}`).get(sid, lc.s);
  const t = db.prepare(`SELECT turn_id, min(seq) s FROM events WHERE session_id=? AND turn_id IS NOT NULL GROUP BY turn_id ORDER BY s DESC LIMIT 1`).get(sid);
  console.log(JSON.stringify({ turn_id: t?.turn_id ?? null, events_all: all.n, since_compaction: since.n }));
} else if (mode === "turns") {
  for (const id of rest) {
    const t = db.prepare(`SELECT turn_id, session_id, min(seq) s, max(seq) e FROM events WHERE turn_id = ? GROUP BY turn_id`).get(id);
    if (!t) {
      console.log(JSON.stringify({ turn_id: id, missing: true, events: [] }));
      continue;
    }
    const rows = db
      .prepare(`SELECT seq, ts, kind, agent_id, turn_id, length(payload_ct) len FROM events WHERE seq BETWEEN ? AND ? AND (turn_id = ? OR turn_id IS NULL) ORDER BY seq`)
      .all(t.s - 3, t.e + 8, t.turn_id);
    console.log(JSON.stringify({ turn_id: t.turn_id, session_id: t.session_id, events: rows.map((r) => [r.seq, r.ts, r.kind, r.agent_id, r.turn_id, r.len]) }));
  }
} else {
  console.log(JSON.stringify({ error: `unknown mode ${mode}` }));
}
