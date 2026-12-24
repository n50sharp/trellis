// Minion flow tests: real files in a temp dir, a real HTTP server on 127.0.0.1.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { createMinionUi, type JoinInfo } from "./index.ts";
import { createContextMeter } from "../web/context_meter.ts";
import { createIsolationController } from "../welcome/index.ts";
import { createRunApprovals } from "../trust/run_approvals.ts";

const dirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "minionui-"));
  dirs.push(d);
  return d;
}
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

async function start(stateDir: string, join: { cur: JoinInfo }, extra: Partial<Parameters<typeof createMinionUi>[0]> = {}) {
  const ui = createMinionUi({ stateDir, join: async () => join.cur, login: () => "sam", ...extra });
  const server = http.createServer((req, res) => {
    ui.handle(req, res).then((ok) => {
      if (!ok) res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as any };
  };
  return { ui, call, close: () => new Promise<void>((r) => server.close(() => r())) };
}

const WELCOME = { name: "Sam", provider: "nous", model: "hermes-4-70b" };

test("minion flow: welcome -> join -> operate, and complete stays operate", async () => {
  const state = tmp();
  const join = { cur: { state: "none" } as JoinInfo };
  const s = await start(state, join);
  try {
    let f = (await s.call("GET", "/mission/api/flow")).body;
    assert.equal(f.role, "minion");
    assert.equal(f.step, "welcome");
    assert.equal(f.setup_complete, false);
    assert.equal(f.mission_id, null);
    assert.deepEqual(f.team, { size: 0, joined: 0 });
    assert.deepEqual(f.join, { state: "none" });

    const put = await s.call("PUT", "/mission/api/welcome", WELCOME);
    assert.equal(put.status, 200);
    f = (await s.call("GET", "/mission/api/flow")).body;
    assert.equal(f.step, "join");
    assert.equal(f.welcome_done, true);

    join.cur = { state: "joined", overlord: "overlord-1" };
    f = (await s.call("POST", "/mission/api/flow/finish")).body;
    assert.equal(f.step, "operate");
    assert.equal(f.setup_complete, true);
    assert.equal(f.join.overlord, "overlord-1");

    // the overlord going away never sends the owner back into setup
    join.cur = { state: "none" };
    f = (await s.call("GET", "/mission/api/flow")).body;
    assert.equal(f.step, "operate");
    assert.equal(f.setup_complete, true);
  } finally {
    await s.close();
  }
});

test("finish answers 409 E_CONFLICT until welcome is saved and the minion has joined", async () => {
  const state = tmp();
  const join = { cur: { state: "pending" } as JoinInfo };
  const s = await start(state, join);
  try {
    let r = await s.call("POST", "/mission/api/flow/finish");
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, "E_CONFLICT");
    await s.call("PUT", "/mission/api/welcome", WELCOME);
    r = await s.call("POST", "/mission/api/flow/finish");
    assert.equal(r.status, 409);
    assert.match(r.body.error.message, /join/);
    join.cur = { state: "joined" };
    r = await s.call("POST", "/mission/api/flow/finish");
    assert.equal(r.status, 200);
    assert.equal(r.body.step, "operate");
  } finally {
    await s.close();
  }
});

test("reset needs the confirm word, keeps the join, and starts again at welcome", async () => {
  const state = tmp();
  const join = { cur: { state: "joined", overlord: "o1" } as JoinInfo };
  const s = await start(state, join);
  try {
    await s.call("POST", "/mission/api/join", { line: "curl -fsSL https://example.test/join | sh" });
    await s.call("PUT", "/mission/api/welcome", WELCOME);
    await s.call("POST", "/mission/api/flow/finish");
    assert.equal((await s.call("POST", "/mission/api/flow/reset", {})).status, 400);
    assert.equal((await s.call("POST", "/mission/api/flow/reset", { confirm: "yes" })).status, 400);
    assert.equal((await s.call("GET", "/mission/api/flow")).body.setup_complete, true);

    const r = await s.call("POST", "/mission/api/flow/reset", { confirm: "reset" });
    assert.equal(r.status, 200);
    assert.equal(r.body.step, "welcome");
    assert.equal(r.body.setup_complete, false);
    assert.equal(r.body.join.state, "joined", "the join stays");
    assert.match((await s.call("GET", "/mission/api/join")).body.line, /example\.test/, "the pasted line stays");
    assert.equal(fs.existsSync(path.join(state, "welcome.json")), false);
  } finally {
    await s.close();
  }
});

test("the setup file survives a restart and holds no secret", async () => {
  const state = tmp();
  const join = { cur: { state: "joined" } as JoinInfo };
  let s = await start(state, join);
  await s.call("PUT", "/mission/api/welcome", WELCOME);
  await s.call("POST", "/mission/api/flow/finish");
  await s.close();

  const rec = JSON.parse(fs.readFileSync(path.join(state, "welcome.json"), "utf8"));
  assert.equal(rec.role, "minion");
  assert.equal(rec.setup_complete, true);
  assert.equal(rec.name, "Sam");
  assert.ok(rec.completed_at);
  assert.deepEqual(Object.keys(rec).sort(), ["at", "by", "completed_at", "model", "name", "provider", "role", "setup_complete"]);
  assert.deepEqual(fs.readdirSync(state).filter((f) => f.includes(".tmp-")), [], "no tmp file left behind");

  s = await start(state, join);
  try {
    const f = (await s.call("GET", "/mission/api/flow")).body;
    assert.equal(f.step, "operate");
    assert.equal(f.setup_complete, true);
  } finally {
    await s.close();
  }
});

test("saving Welcome again after completion keeps setup_complete", async () => {
  const state = tmp();
  const s = await start(state, { cur: { state: "joined" } });
  try {
    await s.call("PUT", "/mission/api/welcome", WELCOME);
    await s.call("POST", "/mission/api/flow/finish");
    await s.call("PUT", "/mission/api/welcome", { ...WELCOME, name: "Sam B" });
    const f = (await s.call("GET", "/mission/api/flow")).body;
    assert.equal(f.setup_complete, true);
    assert.equal(f.step, "operate");
  } finally {
    await s.close();
  }
});

test("an old record without the setup fields stays readable (welcome done, not complete)", async () => {
  const state = tmp();
  fs.writeFileSync(path.join(state, "welcome.json"), JSON.stringify({ name: "Old", provider: "nous", model: "m", by: "human:x", at: "2026-11-01T00:00:00Z" }));
  const s = await start(state, { cur: { state: "joined" } });
  try {
    const f = (await s.call("GET", "/mission/api/flow")).body;
    assert.equal(f.welcome_done, true);
    assert.equal(f.setup_complete, false);
    assert.equal(f.step, "join");
  } finally {
    await s.close();
  }
});

test("a pasted join line makes the state pending; bad lines are refused", async () => {
  const state = tmp();
  const s = await start(state, { cur: { state: "none" } });
  try {
    assert.equal((await s.call("POST", "/mission/api/join", { line: "" })).status, 400);
    assert.equal((await s.call("POST", "/mission/api/join", { line: "a\nb" })).status, 400);
    const r = await s.call("POST", "/mission/api/join", { line: "  trellisd join --token abc  " });
    assert.equal(r.status, 200);
    assert.equal(r.body.state, "pending");
    assert.equal(r.body.line, "trellisd join --token abc");
    assert.equal(fs.statSync(path.join(state, "minion-join.json")).mode & 0o777, 0o600);
    assert.equal((await s.call("GET", "/mission/api/flow")).body.join.state, "pending");
  } finally {
    await s.close();
  }
});

test("tasks, chat and provider routes", async () => {
  const state = tmp();
  const asked: string[] = [];
  const s = await start(state, { cur: { state: "joined" } }, {
    tasks: async () => [{ task_id: "t1", title: "Build it", state: "running" }],
    chat: { history: () => [{ msg_id: "1", role: "owner", text: "hi", at: "" }], ask: async (t) => (asked.push(t), "hello") },
  });
  try {
    assert.deepEqual((await s.call("GET", "/mission/api/minion/tasks")).body.tasks[0].state, "running");
    assert.equal((await s.call("GET", "/mission/api/assist?screen=operate")).body.messages.length, 1);
    const a = await s.call("POST", "/mission/api/assist", { screen: "operate", text: "status?" });
    assert.equal(a.body.say, "hello");
    assert.deepEqual(asked, ["status?"]);
    assert.equal((await s.call("POST", "/ops/setup/provider", { provider: "nous", base_url: "https://x" })).status, 200);
    const k = await s.call("POST", "/ops/setup/provider", { provider: "nous", key: "sk-secret" });
    assert.equal(k.status, 503);
    assert.doesNotMatch(JSON.stringify(k.body), /sk-secret/);
    assert.equal((await s.call("GET", "/mission/api/welcome/models?provider=nous")).status, 404);
    assert.equal((await s.call("GET", "/mission/api/nope")).status, 404);
    assert.equal((await s.call("POST", "/mission/api/assist/new", { screen: "operate" })).status, 404, "no reset on this chat");
  } finally {
    await s.close();
  }
});

test("R30 + D6: minionui stores/keeps provider key via providerSetup and serves /mission/api/welcome/models", async () => {
  const state = tmp();
  let storedKey = "";
  const seenPosts: Array<Record<string, unknown>> = [];
  const seenModels: Array<{ provider: string; refresh?: boolean }> = [];
  const s = await start(state, { cur: { state: "joined" } }, {
    providerSetup: {
      get: async (provider) => ({ provider: provider || "nous", key_set: Boolean(storedKey) }),
      post: async (body) => {
        seenPosts.push(body);
        if (typeof body.key === "string" && body.key.trim()) storedKey = body.key.trim();
        return { ok: true, key_set: Boolean(storedKey) };
      },
    },
    models: {
      list: async (provider, opts) => {
        seenModels.push({ provider, ...(opts?.refresh ? { refresh: true } : {}) });
        return { provider, source: opts?.refresh ? "live" : "cache", fetched_at: "2026-11-28T00:00:00Z", message: "", models: [{ id: "m-live", label: "m-live" }] };
      },
    },
  });
  try {
    const g0 = await s.call("GET", "/ops/setup/provider");
    assert.equal(g0.status, 200);
    assert.equal(g0.body.key_set, false);

    const p1 = await s.call("POST", "/ops/setup/provider", { provider: "nous", base_url: "https://x/v1", key: "sk-minion-secret" });
    assert.equal(p1.status, 200);
    assert.deepEqual(p1.body, { ok: true, key_set: true });
    assert.doesNotMatch(JSON.stringify(p1.body), /sk-minion-secret/);
    assert.equal(storedKey, "sk-minion-secret");

    const g1 = await s.call("GET", "/ops/setup/provider");
    assert.equal(g1.body.key_set, true);
    assert.doesNotMatch(JSON.stringify(g1.body), /sk-minion-secret/);

    const p2 = await s.call("POST", "/ops/setup/provider", { provider: "nous", base_url: "https://x/v1" });
    assert.equal(p2.status, 200);
    assert.deepEqual(p2.body, { ok: true, key_set: true });
    assert.equal(storedKey, "sk-minion-secret");
    assert.equal("key" in seenPosts[1]!, false);

    const m1 = await s.call("GET", "/mission/api/welcome/models?provider=nous");
    assert.equal(m1.status, 200);
    assert.equal(m1.body.source, "cache");
    const m2 = await s.call("GET", "/mission/api/welcome/models?provider=nous&refresh=1");
    assert.equal(m2.status, 200);
    assert.equal(m2.body.source, "live");
    assert.deepEqual(seenModels, [{ provider: "nous" }, { provider: "nous", refresh: true }]);
  } finally {
    await s.close();
  }
});

test("minion page New chat route returns the new session id", async () => {
  const state = tmp();
  let resets = 0;
  const s = await start(state, { cur: { state: "joined" } }, {
    chat: { history: () => [], ask: async () => "ok", reset: () => (resets++, "minion-page-1") },
  });
  try {
    const r = await s.call("POST", "/mission/api/assist/new", { screen: "operate" });
    assert.equal(r.status, 200);
    assert.equal(r.body.session_id, "minion-page-1");
    assert.equal(resets, 1);
  } finally {
    await s.close();
  }
});

test("D5: the minion page answers GET /mission/api/context from the node's meter (never 404 route / 503), also before the first call", async () => {
  const meter = createContextMeter();
  meter.setDefault(async () => ({ used: 0, budget: 655_200, window: 1_000_000, model: "big" }));
  const t = await start(tmp(), { cur: { state: "joined" } }, { contextMeter: meter });
  try {
    const before = await t.call("GET", "/mission/api/context");
    assert.equal(before.status, 200);
    assert.deepEqual(before.body, { used: 0, budget: 655_200, window: 1_000_000, model: "big" });
    meter.feed({ agent: "worker", session_id: "s1", type: "context_usage", data: { used: 42_000, budget: 655_200, window: 1_000_000, model: "big" } });
    const after = await t.call("GET", "/mission/api/context?mission=m-1");
    assert.deepEqual(after.body, { used: 42_000, budget: 655_200, window: 1_000_000, model: "big" });
    assert.equal((await t.call("POST", "/mission/api/context", {})).status, 400);
  } finally {
    await t.close();
  }
});

test("D5: the minion page server serves the meter module the minion page loads (the page whitelist is not this card's file)", async () => {
  const ui = createMinionUi({ stateDir: tmp(), join: async () => ({ state: "joined" }), login: () => "sam" });
  const server = http.createServer((req, res) => void ui.handle(req, res).then((ok) => ok || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const r = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/mission/static/context-meter.mjs`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type") ?? "", /javascript/);
    assert.match(await r.text(), /mountContextMeter/);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("R33 card 5: minion Welcome GET includes isolation and PUT /mission/api/welcome/isolation saves file + ledger", async () => {
  const stateDir = tmp();
  const isoFile = path.join(stateDir, "trellis", "isolation");
  const ledgerEvents: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const isolation = createIsolationController({
    filePath: isoFile,
    coreCall: async (method, params) => {
      if (method === "core.hello") return { isolation: "off" } as never;
      if (method === "ledger.append") {
        const evs = (params as { events: Array<{ kind: string; payload: Record<string, unknown> }> }).events;
        ledgerEvents.push(...evs);
        return [{ event_id: "ev-m1" }] as never;
      }
      throw new Error(`unexpected ${method}`);
    },
  });
  const ui = createMinionUi({ stateDir, join: async () => ({ state: "joined" }), login: () => "sam", isolation });
  const server = http.createServer((req, res) => void ui.handle(req, res).then((ok) => ok || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const g = await (await fetch(`${base}/mission/api/welcome`)).json() as { isolation: { state: string; configured: string } };
    assert.deepEqual(g.isolation, { state: "off", configured: "auto" });
    const put = await fetch(`${base}/mission/api/welcome/isolation`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "on" }),
    });
    assert.equal(put.status, 200);
    assert.equal(fs.readFileSync(isoFile, "utf8").trim(), "on");
    assert.equal(ledgerEvents[0]?.kind, "isolation.mode");
    assert.equal(ledgerEvents[0]?.payload.mode, "on");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("R38 rework: the minion page itself carries the Terminal panel and loads terminal.mjs/css and the mount shim", async () => {
  const stateDir = tmp();
  const ui = createMinionUi({ stateDir, join: async () => ({ state: "joined" }), login: () => "sam" });
  const server = http.createServer((req, res) => void ui.handle(req, res).then((ok) => ok || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/static`;
  try {
    assert.equal((await fetch(`${base}/operate.html`)).status, 404, "behind setup: not served here, the page server redirects");
    fs.writeFileSync(path.join(stateDir, "welcome.json"), JSON.stringify({ name: "Sam", setup_complete: true }));
    for (const page of ["operate.html", "minion-operate.html"]) {
      const html = await (await fetch(`${base}/${page}`)).text();
      assert.match(html, /id="terminal-slot"/);
      assert.match(html, /src="\.\/minion-terminal\.mjs"/);
      assert.match(html, /id="operate-root"/, "the rest of the page is untouched");
    }
    const shim = await fetch(`${base}/minion-terminal.mjs`);
    assert.match(await shim.text(), /mountTerminal\(slot, \{[^}]*callsOnly: true/);
    const mjs = await fetch(`${base}/terminal.mjs`);
    assert.equal(mjs.status, 200);
    assert.match(await mjs.text(), /export function mountTerminal/);
    const css = await fetch(`${base}/terminal.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get("content-type") ?? "", /css/);
    for (const [f, ct] of [
      ["voice.mjs", /javascript/],
      ["voice-player.mjs", /javascript/],
      ["voice-echo.mjs", /javascript/],
      ["voice.css", /css/],
    ] as const) {
      const r = await fetch(`${base}/${f}`);
      assert.equal(r.status, 200, f);
      assert.match(r.headers.get("content-type") ?? "", ct, f);
    }
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("R33 card 5: minion Welcome GET includes isolation and PUT /mission/api/welcome/isolation saves file + ledger", async () => {
  const stateDir = tmp();
  const isoFile = path.join(stateDir, "trellis", "isolation");
  const ledgerEvents: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const isolation = createIsolationController({
    filePath: isoFile,
    coreCall: async (method, params) => {
      if (method === "core.hello") return { isolation: "off" } as never;
      if (method === "ledger.append") {
        const evs = (params as { events: Array<{ kind: string; payload: Record<string, unknown> }> }).events;
        ledgerEvents.push(...evs);
        return [{ event_id: "ev-m1" }] as never;
      }
      throw new Error(`unexpected ${method}`);
    },
  });
  const ui = createMinionUi({ stateDir, join: async () => ({ state: "joined" }), login: () => "sam", isolation });
  const server = http.createServer((req, res) => void ui.handle(req, res).then((ok) => ok || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const g = await (await fetch(`${base}/mission/api/welcome`)).json() as { isolation: { state: string; configured: string } };
    assert.deepEqual(g.isolation, { state: "off", configured: "auto" });
    const put = await fetch(`${base}/mission/api/welcome/isolation`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "on" }),
    });
    assert.equal(put.status, 200);
    assert.equal(fs.readFileSync(isoFile, "utf8").trim(), "on");
    assert.equal(ledgerEvents[0]?.kind, "isolation.mode");
    assert.equal(ledgerEvents[0]?.payload.mode, "on");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test("R44: the minion canvas pane is kept on the machine; every screen reads it", async () => {
  const s = await start(tmp(), { cur: { state: "none" } as JoinInfo });
  try {
    const { minionCanvas } = await import("../canvasstate/minion.ts");
    minionCanvas.clear();
    minionCanvas.setMain("");
    assert.deepEqual((await s.call("GET", "/mission/api/minion/canvas")).body, { main: "" });
    // Part A: a pane other than the agent's is the owner's pick and holds (owner_pick)
    assert.deepEqual((await s.call("POST", "/mission/api/minion/canvas", { key: "n1\0p2" })).body, { main: "n1\0p2", owner_pick: true });
    assert.deepEqual((await s.call("GET", "/mission/api/minion/canvas")).body, { main: "n1\0p2", owner_pick: true });
    // the agent's own pane: the canvas follows the agent again (no owner_pick)
    minionCanvas.agentUses("n1\0p3");
    assert.deepEqual((await s.call("GET", "/mission/api/minion/canvas")).body, { main: "n1\0p2", owner_pick: true }, "the pick holds against the agent");
    assert.deepEqual((await s.call("POST", "/mission/api/minion/canvas", { key: "n1\0p3" })).body, { main: "n1\0p3" });
    minionCanvas.clear();
    assert.equal((await s.call("POST", "/mission/api/minion/canvas", { key: 5 })).status, 400);
  } finally {
    await s.close();
  }
});

// The minion page only SHOWS the mode (no way to set it here) and holds the Apprentice approvals of this machine.
test("R73 minion page: the mode is shown read-only, per mode the rule for this machine", async () => {
  const ra = createRunApprovals();
  const s = await start(tmp(), { cur: { state: "joined", overlord: "o" } }, { runApprovals: ra });
  try {
    const none = (await s.call("GET", "/mission/api/minion/mode")).body;
    assert.equal(none.mode, null);
    const seen: Record<string, string> = {};
    for (const [mode, label] of [["advisor", "Apprentice"], ["operator", "Operator"], ["supervisor", "Supervisor"]] as const) {
      ra.setMissionMode(`m-${mode}`, mode);
      const r = (await s.call("GET", "/mission/api/minion/mode")).body;
      assert.equal(r.mode, mode);
      assert.equal(r.label, label);
      assert.equal(r.run_approval, mode === "advisor");
      seen[mode] = r.rule;
    }
    assert.match(seen.advisor!, /waits for your approval on this machine/);
    assert.match(seen.operator!, /No approval here/);
    assert.match(seen.supervisor!, /Fully automatic/);
    for (const m of ["POST", "PUT"]) assert.equal((await s.call(m, "/mission/api/minion/mode", { mode: "operator" })).status, 404, `${m} mode: the minion cannot set the mode`);
  } finally {
    await s.close();
  }
});

test("R73 minion page: a waiting Apprentice task is listed and Approve / Deny decide it on this machine", async () => {
  const ra = createRunApprovals();
  const s = await start(tmp(), { cur: { state: "joined", overlord: "o" } }, { runApprovals: ra });
  try {
    const a = ra.request({ mission_id: "m1", task_id: "t1", minion: "effibit01", what: "open the layer" });
    const b = ra.request({ mission_id: "m1", task_id: "t2", minion: "effibit01", what: "save it" });
    let list = (await s.call("GET", "/mission/api/minion/run-approvals")).body.approvals;
    assert.deepEqual(list.map((x: { id: string; state: string }) => [x.id, x.state]), [[a.approval.id, "pending"], [b.approval.id, "pending"]]);
    assert.equal((await s.call("POST", `/mission/api/minion/run-approvals/${encodeURIComponent(a.approval.id)}`, { decision: "maybe" })).status, 400);
    assert.equal((await s.call("POST", `/mission/api/minion/run-approvals/${encodeURIComponent(a.approval.id)}`, { decision: "approve" })).status, 200);
    assert.equal((await s.call("POST", `/mission/api/minion/run-approvals/${encodeURIComponent(b.approval.id)}`, { decision: "deny" })).status, 200);
    assert.deepEqual([await a.decision, await b.decision], ["approve", "deny"]);
    assert.equal((await s.call("POST", `/mission/api/minion/run-approvals/${encodeURIComponent(a.approval.id)}`, { decision: "approve" })).status, 409, "already decided");
    list = (await s.call("GET", "/mission/api/minion/run-approvals")).body.approvals;
    assert.deepEqual(list.map((x: { state: string; decided_by?: string }) => [x.state, x.decided_by]), [["approved", "sam"], ["denied", "sam"]]);
  } finally {
    await s.close();
  }
});

test("V13J a minion's PUT /mission/api/welcome keeps reasoning_effort, absent keeps it, empty removes it", async () => {
  const dir = tmp();
  const s = await start(tmp(), { cur: { state: "none" } as JoinInfo }, { configDir: dir });
  const model = "deepseek/deepseek-v4-flash-0731";
  const put = (extra: Record<string, unknown>) => s.call("PUT", "/mission/api/welcome", { name: "Sam", provider: "nous", model, ...extra });
  const effort = async () => (await s.call("GET", "/mission/api/welcome")).body.reasoning_efforts?.[model];
  const toml = () => fs.readFileSync(path.join(dir, "models.toml"), "utf8");
  try {
    assert.equal((await put({ reasoning_effort: "high" })).status, 200);
    assert.match(toml(), /^reasoning_effort = "high"$/m);
    assert.equal(await effort(), "high");
    assert.equal((await put({})).status, 200);
    assert.equal(await effort(), "high");
    assert.equal((await put({ reasoning_effort: "" })).status, 200);
    assert.equal(await effort(), "");
    assert.doesNotMatch(toml(), /reasoning/);
  } finally {
    await s.close();
  }
});

// ---- ax30: a local group (join.network "local") ------------------------------------------------------------------

const LOCAL_FACTS = {
  network: "local",
  not_connected: "Cannot reach the main machine at 192.168.1.20 (ngom-pc). Check that it is switched on and on the same network. Kheira keeps trying.",
  overlord_addr: "192.168.1.20",
  overlord_host: "ngom-pc",
};

test("ax30: GET /mission/api/join carries network, not_connected, overlord_addr and overlord_host, also when a pasted line makes it pending", async () => {
  const info = { state: "none" as const, ...LOCAL_FACTS };
  const s = await start(tmp(), { cur: info });
  try {
    assert.deepEqual((await s.call("GET", "/mission/api/join")).body, info);
    const posted = await s.call("POST", "/mission/api/join", { line: "trellisd join --token abc" });
    assert.deepEqual(posted.body, { ...info, state: "pending", line: "trellisd join --token abc" });
    assert.deepEqual((await s.call("GET", "/mission/api/join")).body, posted.body);
  } finally {
    await s.close();
  }
});

test("ax30: in a local group the finish and join errors say 'main machine'", async () => {
  const info = { state: "none" as const, network: "local" };
  const s = await start(tmp(), { cur: info });
  try {
    await s.call("PUT", "/mission/api/welcome", WELCOME);
    const finish = await s.call("POST", "/mission/api/flow/finish");
    assert.equal(finish.status, 409);
    assert.equal(finish.body.error.message, "join the main machine first");
    const join = await s.call("POST", "/mission/api/join", { line: "" });
    assert.equal(join.status, 400);
    assert.equal(join.body.error.message, "paste the join line from the main machine's Team page");
  } finally {
    await s.close();
  }
});

test("ax30 guard: in a Tailscale group the finish and join errors keep the word 'overlord'", async () => {
  const s = await start(tmp(), { cur: { state: "none" } });
  try {
    await s.call("PUT", "/mission/api/welcome", WELCOME);
    const finish = await s.call("POST", "/mission/api/flow/finish");
    assert.equal(finish.status, 409);
    assert.equal(finish.body.error.message, "join the overlord first");
    const join = await s.call("POST", "/mission/api/join", { line: "" });
    assert.equal(join.status, 400);
    assert.equal(join.body.error.message, "paste the join line from the overlord's Team page");
  } finally {
    await s.close();
  }
});
