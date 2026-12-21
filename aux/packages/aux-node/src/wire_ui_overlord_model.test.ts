// v1.4.0 cu17a: one model selection. A Welcome save (the real wired page) writes every profile that runs the main model,
// taken from the registry in agent_profiles.ts, not from a list kept by hand next to the page.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";

import { loadAgentProfile, loadModelsCatalog } from "./config.ts";
import { createMinionUi } from "../../mission/src/minionui/index.ts";
import { mainModelProfiles } from "./agent_profiles.ts";
import { tempDir, writeConfig } from "./testutil.ts";
import { wireUiOverlord } from "./wire_ui_overlord.ts";

const profile = (role: string, model: string) => `schema_version = 1\npersona = "p"\nrole = "${role}"\nmodel = "${model}"\n`;

test("cu17a: a Welcome save sets the model of every main-model profile (planner and an owner's own profile too); background keeps its own", async (t) => {
  const dir = tempDir(t, "trellis-cu17a-");
  const configDir = writeConfig(dir, {
    "agents/overlord.toml": profile("overlord", "m-old"),
    "agents/coder.toml": profile("worker", "m-other"),
    "agents/background.toml": profile("background", "m-cheap"),
  });
  const core = { call: async (method: string) => (method === "ledger.read" ? { events: [] } : method === "fleet.status" ? { nodes: [], health: [] } : method === "fleet.invites" ? { invites: [] } : {}), subscribe: () => () => {}, ledgerAppend: async () => [], ledgerRead: async () => [], ledgerReadImported: async () => [], hello: async () => ({ role: "overlord" }), reply: async () => {} };
  const errors: unknown[] = [];
  const ui = wireUiOverlord({ port: core, append: async () => [], router: { listMissions: () => [] }, ledger: core, fleetStatus: async () => ({ nodes: [] }), config: {}, onError: (e: unknown) => errors.push(e), configDir, stateDir: dir } as unknown as Parameters<typeof wireUiOverlord>[0]);
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(async () => {
    server.close();
    await ui();
  });
  const model = "claude-sonnet-5-5";
  const res = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/welcome`, {
    method: "PUT",
    headers: { "content-type": "application/json", "Trellis-Login": "alice" },
    body: JSON.stringify({ name: "Alice", provider: "claude", model }),
  });
  assert.equal(res.status, 200, await res.clone().text());
  assert.deepEqual(errors, []);
  const files = fs.readdirSync(path.join(configDir, "agents")).filter((f) => f.endsWith(".toml")).sort().map((f) => f.slice(0, -5));
  const models = Object.fromEntries(files.map((a) => [a, loadAgentProfile(configDir, a)?.model]));
  assert.deepEqual(models, { background: "m-cheap", coder: model, overlord: model, "overlord-assist": model, "overlord-plan": model, worker: model });
  assert.ok(loadModelsCatalog(configDir).some((m) => m.id === model), "models.toml holds the selected model");
});

test("cu17a: mainModelProfiles is every agent file but background, the overlord first; no agents folder is an empty list", (t) => {
  const dir = tempDir(t, "trellis-cu17a-reg-");
  assert.deepEqual(mainModelProfiles(path.join(dir, "none")), []);
  const agents = ["worker", "background", "coder", "overlord-plan", "overlord-assist", "overlord"];
  const configDir = writeConfig(dir, { ...Object.fromEntries(agents.map((a) => [`agents/${a}.toml`, profile("r", "m")])), "agents/notes.txt": "x" });
  assert.deepEqual(mainModelProfiles(configDir), ["overlord", "overlord-assist", "coder", "overlord-plan", "worker"]);
});

test("cu17a: a Welcome save on a minion reaches the minion's own agent (worker), which the old built-in list did not name", async (t) => {
  const dir = tempDir(t, "trellis-cu17a-min-");
  const configDir = writeConfig(dir, { "agents/worker.toml": profile("worker", "m-old"), "agents/background.toml": profile("background", "m-cheap") });
  const ui = createMinionUi({ stateDir: dir, configDir, join: async () => ({ state: "none" }), login: () => "sam" });
  const server = http.createServer((req, res) => void ui.handle(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/welcome`;
  const res = await fetch(url, { method: "PUT", headers: { "content-type": "application/json", "Trellis-Login": "sam" }, body: JSON.stringify({ name: "Sam", provider: "claude", model: "claude-sonnet-5-5" }) });
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal(((await res.json()) as { model: string }).model, "claude-sonnet-5-5");
  assert.equal(loadAgentProfile(configDir, "worker")?.model, "claude-sonnet-5-5");
  assert.equal(loadAgentProfile(configDir, "background")?.model, "m-cheap");
});
