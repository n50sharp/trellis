// Child process for the durability test: open node.db, remember one item through a fake ledger, print its id,
// then stay alive until the parent kills it (SIGKILL / TerminateProcess) right after reading the line.
import { openNodeDb } from "../db.ts";
import { remember } from "../remember.ts";

const path = process.argv[2];
if (path === undefined) throw new Error("usage: remember-child.ts <node.db>");
const db = openNodeDb(path, { vectors: true });
let seq = 0;
const r = await remember(
  db,
  { text: "The durable fact survives kill -9 of trellis-aux", agent_id: "a1", source_event_ids: ["ev-src-1"] },
  {
    append: async (events) =>
      events.map(() => {
        seq++;
        return { event_id: `ev-child-${seq}`, seq, hash: "sha256:" + "0".repeat(64), ts: new Date().toISOString() };
      }),
  },
);
process.stdout.write(`ITEM ${r.item_id}\n`);
// Keep the db open and the process busy; the parent kills us.
setInterval(() => db.status(), 50);
