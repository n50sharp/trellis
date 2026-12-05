#!/usr/bin/env node
// D108f (Kheira v1.0.7): finds the model key for run-on-ryzen.sh --agent. Prints the key (default) or only where it came from (--source),
// for use in a command substitution; nothing else is ever printed. Exit 1 when there is no key.
//   node agent-key.mjs [--source] [--agent-key-file PATH]     |     ... | EXPLORE_AGENT_KEY=<key> node agent-key.mjs --scrub-stdin
import { resolveAgentKey, scrub } from "./agent-lib.mjs";

const argv = process.argv.slice(2);
if (argv.includes("--scrub-stdin")) {
  // a last filter on what comes back from Ryzen: the key (EXPLORE_AGENT_KEY of this process) is hidden in every line
  const k = process.env.EXPLORE_AGENT_KEY ?? "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (d) => process.stdout.write(scrub(d, k)));
  process.stdin.on("end", () => process.exit(0));
} else {
  const i = argv.indexOf("--agent-key-file");
  const r = resolveAgentKey({ keyFile: i >= 0 ? argv[i + 1] : undefined });
  if (!r.key) process.exit(1);
  process.stdout.write(argv.includes("--source") ? r.source : r.key);
}
