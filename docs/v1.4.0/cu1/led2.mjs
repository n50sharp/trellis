import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync("C:/Users/<owner-user>/cu1-scratch/ledger.db", { readOnly: true });
const tabs = db.prepare("select name from sqlite_master where type='table'").all().map(r=>r.name);
console.log("tables:", tabs.join(","));
for (const t of tabs) { if (t.startsWith("sqlite_")) continue; const cols = db.prepare(`pragma table_info(${t})`).all().map(c=>c.name); console.log(t, cols.join("|")); }
