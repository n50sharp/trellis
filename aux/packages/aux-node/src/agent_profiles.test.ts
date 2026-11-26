// Card t_9ecd4077: pane toolset defaults and migration for the overlord's agent profiles.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureOverlordAgentProfiles, withToolset } from "./agent_profiles.ts";
import { loadAgentProfile } from "./config.ts";
import { paneTools, Registry } from "../../tools/src/index.ts";

const dirWith = (files: Record<string, string>): string => {
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), "t9ecd-"));
  fs.mkdirSync(path.join(cfg, "agents"));
  for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(cfg, "agents", `${n}.toml`), t);
  return cfg;
};
const read = (cfg: string, n: string) => fs.readFileSync(path.join(cfg, "agents", `${n}.toml`), "utf8");

test("withToolset appends once and keeps other settings", () => {
  assert.equal(withToolset('model = "m"\ntoolsets = ["memory","history"]\nrole = "x"\n', "pane"), 'model = "m"\ntoolsets = ["memory", "history", "pane"]\nrole = "x"\n');
  const once = withToolset('toolsets = []\n', "pane");
  assert.equal(once, 'toolsets = ["pane"]\n');
  assert.equal(withToolset(once, "pane"), once);
  assert.equal(withToolset('role = "x"\n[caps]\nturns = 3\n', "pane"), 'role = "x"\ntoolsets = ["pane"]\n[caps]\nturns = 3\n');
});

test("migration: an existing overlord.toml gains pane and keeps everything else; assist and worker are created", () => {
  const cfg = dirWith({ overlord: 'persona = "p"\nrole = "overlord"\nmodel = "m1"\ntoolsets = ["memory", "history"]\n[caps]\nturns = 9\n' });
  const r = ensureOverlordAgentProfiles(cfg);
  assert.deepEqual(r.changed.sort(), ["overlord", "overlord-assist", "worker"]);
  const o = loadAgentProfile(cfg, "overlord")!;
  assert.deepEqual(o.toolsets.sort(), ["history", "memory", "pane"]);
  assert.equal(o.model, "m1");
  assert.match(read(cfg, "overlord"), /\[caps\]\nturns = 9/);
  for (const n of ["overlord-assist", "worker"]) {
    const p = loadAgentProfile(cfg, n)!;
    assert.ok(p.toolsets.includes("pane"), n);
    assert.equal(p.model, "m1");
  }
  assert.deepEqual(ensureOverlordAgentProfiles(cfg).changed, [], "second start changes nothing");
});

test("migration: an old no-tools assist profile gets pane; no model means no worker yet", () => {
  const cfg = dirWith({ "overlord-assist": 'persona = "a"\nrole = "assistant"\ntoolsets = []\n' });
  ensureOverlordAgentProfiles(cfg);
  assert.ok(loadAgentProfile(cfg, "overlord-assist")!.toolsets.includes("pane"));
  assert.equal(fs.existsSync(path.join(cfg, "agents", "worker.toml")), false);
});

test("the assist and overlord profiles resolve the pane tools in the registry", () => {
  const cfg = dirWith({ overlord: 'persona = "p"\nrole = "overlord"\nmodel = "m1"\ntoolsets = ["memory", "history"]\n' });
  ensureOverlordAgentProfiles(cfg);
  const reg = new Registry();
  for (const t of paneTools(() => undefined)) reg.register(t);
  for (const n of ["overlord", "overlord-assist", "worker"]) {
    const names = reg.forAgent(loadAgentProfile(cfg, n)!.toolsets).map((t) => t.name);
    for (const t of ["pane_list", "pane_snapshot", "pane_act", "pane_open"]) assert.ok(names.includes(t), `${n} lacks ${t}`);
  }
});
