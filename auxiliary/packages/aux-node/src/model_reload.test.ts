// v1.3.2 mr0 (harness docs/v1.3.2/v132-design.md "mr0"; findings docs/v1.3.2/mr0-model-reload.md):
// a model changed in Welcome must reach the agent that runs the next mission turn, and Welcome must show the model
// the agent files hold. Real Welcome save (mission welcome.ts), real AgentManager (agents.ts) over a fake core
// socket (testutil.ts): the agent's model is what bus.hello answers in `profile.model` (agents.ts awaitBusHello).
// On the main machine a mission step runs on agent "overlord" (fleet.ts selfAgent); Welcome also writes
// overlord-assist (chat) and worker. mr1 (v132-design.md "mr1") unskipped the three tests that failed on main: AgentManager.startAgent
// now restarts an idle agent whose model on disk differs from its hello, and Welcome shows the agent files' model.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";

import { createWelcome } from "../../mission/src/welcome/index.ts";
import { AgentManager } from "./agents.ts";
import { loadAgentProfile } from "./config.ts";
import { startFakeCore, tempDir, waitFor, writeConfig } from "./testutil.ts";

const DEEPSEEK = "deepseek/deepseek-v4-flash-0731"; // nous preset (providers.ts)
const CLAUDE = "claude-sonnet-5-5[1m]"; // claude preset, the model of 17 Dec on Ryzen
const AGENTS = ["overlord", "overlord-assist", "worker"]; // what wire_ui_overlord.ts hands createWelcome
const MIN = 60_000;

const profile = (role: string) => `schema_version = 1\npersona = "Helper"\nrole = "${role}"\nmodel = "${DEEPSEEK}"\n`;

async function setup(t: Parameters<typeof tempDir>[0]) {
  const dir = tempDir(t, "trellis-mr0-");
  const configDir = writeConfig(dir, {
    "agents/overlord.toml": profile("overlord"),
    "agents/overlord-assist.toml": profile("assist"),
    "agents/worker.toml": profile("worker"),
  });
  const stateDir = path.join(dir, "state");
  fs.mkdirSync(stateDir, { recursive: true });
  const welcome = createWelcome({ configDir, stateDir, agents: AGENTS });
  // models.toml gets the deepseek section the way Welcome writes it, so bus.hello finds the model in the catalog
  await welcome.save({ name: "Cheng", provider: "nous", model: DEEPSEEK });

  const hellos: Array<{ agent: string; launchId: string; model: string }> = [];
  const core = await startFakeCore(dir, {
    onAgent: async (ctx) => {
      ctx.peer.handle("turn.run", () => ({ ok: true }));
      const res = (await ctx.peer.call("bus.hello", { agent: ctx.agent, launch_id: ctx.launchId, version: "0.1.0" }).catch(() => null)) as {
        profile?: { model?: string };
      } | null;
      hellos.push({ agent: ctx.agent, launchId: ctx.launchId, model: String(res?.profile?.model ?? "") });
    },
  });
  const clock = { t: 1_000_000, now: () => clock.t };
  const stopped: string[] = [];
  const agents = new AgentManager({
    core: new CoreClient({ endpoint: core.endpoint }),
    configDir,
    idleClock: clock,
    idleCheckMs: 0,
    onAgentStopped: (a) => void stopped.push(a),
  });
  t.after(async () => {
    agents.closeAll();
    await core.close();
  });
  /**
   * The model of the overlord process that runs the next mission turn: startAgent is what every turn calls first, and
   * its launch said hello with that model (the fake core records the answer a moment after startAgent resolves).
   */
  const nextTurnModel = async (): Promise<string> => {
    const { launch_id } = await agents.startAgent("overlord");
    await waitFor(() => hellos.some((h) => h.launchId === launch_id), 2000, "overlord hello");
    return hellos.find((h) => h.launchId === launch_id)!.model;
  };
  return { configDir, stateDir, welcome, agents, hellos, clock, stopped, nextTurnModel };
}

const fileModels = (configDir: string) => Object.fromEntries(AGENTS.map((a) => [a, loadAgentProfile(configDir, a)?.model ?? null]));

test("a model saved in Welcome reaches the next mission turn of the running overlord agent", async (t) => {
  const { welcome, configDir, nextTurnModel } = await setup(t);
  assert.equal(await nextTurnModel(), DEEPSEEK, "the overlord starts on deepseek");

  await welcome.save({ name: "Cheng", provider: "claude", model: CLAUDE });
  assert.deepEqual(fileModels(configDir), { overlord: CLAUDE, "overlord-assist": CLAUDE, worker: CLAUDE }, "Welcome wrote every agent file");

  assert.equal(await nextTurnModel(), CLAUDE, "the next mission turn must run on the model just saved in Welcome");
});

test("a hand edit of the agent files back to deepseek reaches the next mission turn", async (t) => {
  // Ryzen 17 Dec: files back to deepseek at 14:06:06Z, the worker still said Claude at 14:07:41Z, until aux restarted.
  const { welcome, configDir, nextTurnModel } = await setup(t);
  await welcome.save({ name: "Cheng", provider: "claude", model: CLAUDE });
  assert.equal(await nextTurnModel(), CLAUDE, "the overlord starts on Claude");

  for (const a of AGENTS) {
    const f = path.join(configDir, "agents", `${a}.toml`);
    fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(`model = "${CLAUDE}"`, `model = "${DEEPSEEK}"`));
  }
  assert.equal(await nextTurnModel(), DEEPSEEK, "the next mission turn must run on the model now in overlord.toml");
});

test("control: after the overlord process stops (idle stop or aux restart) the next turn has the new model", async (t) => {
  // Passes on main: the model is read once, at bus.hello, so a new process is what picks the change up.
  const { welcome, agents, clock, stopped, hellos, nextTurnModel } = await setup(t);
  assert.equal(await nextTurnModel(), DEEPSEEK);
  await welcome.save({ name: "Cheng", provider: "claude", model: CLAUDE });

  clock.t += 31 * MIN;
  assert.equal(await agents.sweepIdle(), 1);
  await waitFor(() => stopped.includes("overlord"), 2000, "overlord stop");
  assert.equal(await nextTurnModel(), CLAUDE);
  assert.equal(hellos.filter((h) => h.agent === "overlord").length, 2, "a second overlord process said hello");
});

test("after a Welcome save, welcome.json and the agent files hold the same model", async (t) => {
  const { welcome, configDir, stateDir } = await setup(t);
  await welcome.save({ name: "Cheng", provider: "claude", model: CLAUDE });
  const saved = JSON.parse(fs.readFileSync(path.join(stateDir, "welcome.json"), "utf8")) as { model: string };
  assert.equal(saved.model, CLAUDE);
  assert.deepEqual(fileModels(configDir), { overlord: CLAUDE, "overlord-assist": CLAUDE, worker: CLAUDE });
  assert.equal((await welcome.get()).model, CLAUDE);
});

test("after a hand edit of the agent files, Welcome shows the model the files hold", async (t) => {
  // Ryzen 17 Dec: the files say deepseek since 14:06:06Z, welcome.json still says claude-sonnet-5-5[1m] (at 13:45:07Z).
  const { welcome, configDir } = await setup(t);
  await welcome.save({ name: "Cheng", provider: "claude", model: CLAUDE });
  for (const a of AGENTS) {
    const f = path.join(configDir, "agents", `${a}.toml`);
    fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(`model = "${CLAUDE}"`, `model = "${DEEPSEEK}"`));
  }
  assert.deepEqual(fileModels(configDir), { overlord: DEEPSEEK, "overlord-assist": DEEPSEEK, worker: DEEPSEEK });
  const shown = await welcome.get();
  assert.equal(shown.model, DEEPSEEK, "Welcome must show the model the agent files hold");
  assert.equal(shown.provider, "nous");
});
