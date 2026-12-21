// v1.4.0 cu17a model gate: READ-ONLY probe, run on the node with its own node.exe (probe.sh). One JSON line.
//   files       -> {"agents": {"<agent>": "<model line of its file>"}, "sections": ["<model id in models.toml>"]}
//   seq         -> {"seq": <the ledger's newest seq>}
//   rows <seq>  -> {"rows": [{seq, ts, kind, agent, model, provider, lane, from, to}]} after that seq: which model answered. No other
//                  payload field is read out; a payload that is not plain JSON gives {"unreadable": true}.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const args = process.argv.slice(2);
const conf = process.env.MODEL_GATE_CONF ?? "C:/ProgramData/Trellis/auxconf";
const ledger = () => new DatabaseSync(process.env.REGRESS_LEDGER ?? "C:/ProgramData/Trellis/core/ledger.db", { readOnly: true });
const [mode, from] = args;
if (mode === "files") {
  const dir = path.join(conf, "agents");
  const agents = {};
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".toml")).sort()) {
    agents[f.slice(0, -5)] = /^\s*model\s*=\s*["']([^"']*)["']/m.exec(fs.readFileSync(path.join(dir, f), "utf8"))?.[1] ?? "";
  }
  const sections = [...fs.readFileSync(path.join(conf, "models.toml"), "utf8").matchAll(/^\s*\[model\.(?:"([^"]+)"|([^\]]+))\]/gm)].map((m) => m[1] ?? m[2]);
  console.log(JSON.stringify({ agents, sections }));
} else if (mode === "seq") {
  console.log(JSON.stringify({ seq: ledger().prepare("SELECT coalesce(max(seq),0) s FROM events").get().s }));
} else if (mode === "rows") {
  const rows = ledger()
    .prepare("SELECT seq, ts, kind, agent_id agent, CAST(payload_ct AS TEXT) p FROM events WHERE seq > ? AND kind IN ('usage','fallback','model_change') ORDER BY seq")
    .all(Number(from))
    .map(({ p, ...r }) => {
      try {
        const { model, provider, lane, from: was, to } = JSON.parse(p);
        return { ...r, model, provider, lane, from: was, to };
      } catch {
        return { ...r, unreadable: true };
      }
    });
  console.log(JSON.stringify({ rows }));
} else {
  console.log(JSON.stringify({ error: `unknown mode ${mode}` }));
}
