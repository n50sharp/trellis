import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createWelcome } from "./welcome.ts";
import { createFlow } from "./flow.ts";
import { handleWelcome, checkClaudeCliStatus, ownClaude } from "./api.ts";
import { createClaudeLoginRunner } from "./claude_login.ts";
import { createIsolationController } from "./isolation.ts";

test("GET/PUT welcome and GET flow over http", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "welcome-api-"));
  const welcome = createWelcome({ configDir: dir, stateDir: dir });
  const flow = createFlow({
    welcomeDone: async () => (await welcome.get()).done,
    setupComplete: () => welcome.setupComplete(),
    missionId: async () => null,
    team: async () => ({ size: 0, joined: 0 }),
    machinesOnline: async () => 0,
  });
  const deps = { welcome, flow, owner: (r: http.IncomingMessage) => (typeof r.headers["trellis-login"] === "string" ? r.headers["trellis-login"] : null) };
  const srv = http.createServer(async (req, res) => {
    if (!(await handleWelcome(deps, req, res))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  try {
    const h = { "trellis-login": "ada", "content-type": "application/json" };
    assert.equal((await (await fetch(`${base}/mission/api/flow`, { headers: h })).json() as { step: string }).step, "welcome");
    const body = JSON.stringify({ name: "Ada", provider: "nous", model: "deepseek/deepseek-v4-flash-0731" });
    assert.equal((await fetch(`${base}/mission/api/welcome`, { method: "PUT", body })).status, 401);
    const un = await fetch(`${base}/mission/api/welcome`, { method: "PUT", body });
    assert.equal(((await un.json()) as { error: { code: string } }).error.code, "E_UNAUTHENTICATED");
    const put = await fetch(`${base}/mission/api/welcome`, { method: "PUT", headers: h, body });
    assert.equal(put.status, 200);
    const g = (await (await fetch(`${base}/mission/api/welcome`, { headers: h })).json()) as { done: boolean; name: string; providers: unknown[] };
    assert.deepEqual([g.done, g.name, g.providers.length], [true, "Ada", 6]);
    assert.equal((await (await fetch(`${base}/mission/api/flow`, { headers: h })).json() as { step: string }).step, "mission");
    const bad = await fetch(`${base}/mission/api/welcome`, { method: "PUT", headers: h, body: JSON.stringify({ name: "A", provider: "zz", model: "m" }) });
    assert.equal(bad.status, 400);
    assert.equal(((await bad.json()) as { error: { code: string } }).error.code, "E_BAD_REQUEST");
  } finally {
    srv.close();
  }
});

test("finish answers 409 until every step is done, then 200 and operate; reset needs the confirm word and keeps missions", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "welcome-finish-"));
  const welcome = createWelcome({ configDir: dir, stateDir: dir });
  const world = { mission: null as string | null, team: { size: 0, joined: 0, invited: 0 }, online: 0 };
  const flow = createFlow({
    welcomeDone: async () => (await welcome.get()).done,
    setupComplete: () => welcome.setupComplete(),
    missionId: async () => world.mission,
    team: async () => world.team,
    machinesOnline: async () => world.online,
  });
  const deps = { welcome, flow, owner: (r: http.IncomingMessage) => (typeof r.headers["trellis-login"] === "string" ? r.headers["trellis-login"] : null) };
  const srv = http.createServer(async (req, res) => {
    if (!(await handleWelcome(deps, req, res))) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const h = { "trellis-login": "ada", "content-type": "application/json" };
  const post = (p: string, body?: unknown, headers = h) => fetch(`${base}/mission/api/flow/${p}`, { method: "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) });
  try {
    assert.equal((await post("finish", undefined, { "content-type": "application/json" })).status, 401);
    let r = await post("finish");
    assert.equal(r.status, 409);
    const err = (await r.json()) as { error: { code: string; message: string } };
    assert.equal(err.error.code, "E_CONFLICT");
    assert.match(err.error.message, /welcome/i);
    await fetch(`${base}/mission/api/welcome`, { method: "PUT", headers: h, body: JSON.stringify({ name: "Ada", provider: "nous", model: "deepseek/deepseek-v4-flash-0731" }) });
    assert.match(((await (await post("finish")).json()) as { error: { message: string } }).error.message, /mission/i);
    world.mission = "m1";
    assert.match(((await (await post("finish")).json()) as { error: { message: string } }).error.message, /team/i);
    world.team = { size: 2, joined: 0, invited: 1 };
    r = await post("finish");
    assert.equal(r.status, 200);
    const f = (await r.json()) as { step: string; setup_complete: boolean };
    assert.deepEqual([f.step, f.setup_complete], ["operate", true]);
    // finishing twice is fine; offline machines never send the owner back
    assert.equal((await post("finish")).status, 200);
    world.team = { size: 0, joined: 0, invited: 0 };
    assert.equal(((await (await fetch(`${base}/mission/api/flow`, { headers: h })).json()) as { step: string }).step, "operate");

    assert.equal((await post("reset", {})).status, 400);
    assert.equal((await post("reset", { confirm: "yes" })).status, 400);
    assert.equal((await post("reset", { confirm: "reset" }, { "content-type": "application/json" })).status, 401);
    r = await post("reset", { confirm: "reset" });
    assert.equal(r.status, 200);
    const g = (await r.json()) as { step: string; setup_complete: boolean; mission_id: string | null };
    assert.deepEqual([g.step, g.setup_complete, g.mission_id], ["welcome", false, "m1"]);
    assert.equal((await fetch(`${base}/mission/api/flow/finish`, { headers: h })).status, 404);
  } finally {
    srv.close();
  }
});

test("cu17a: GET /mission/api/welcome/models never changes the agent's model when a live list loads", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "welcome-api-d7-"));
  fs.mkdirSync(path.join(dir, "agents"), { recursive: true });
  fs.writeFileSync(path.join(dir, "agents", "overlord.toml"), `persona = "p"\nmodel = "Deepseek v4.1 flash"\n`);
  const welcome = createWelcome({ configDir: dir, stateDir: dir, agents: ["overlord"] });
  const flow = createFlow({
    welcomeDone: async () => false,
    setupComplete: async () => false,
    missionId: async () => null,
    team: async () => ({ size: 0, joined: 0 }),
    machinesOnline: async () => 0,
  });
  const deps = {
    welcome,
    flow,
    owner: () => "ada",
    models: {
      list: async () => ({
        provider: "nous",
        source: "live",
        fetched_at: "2026-11-28T00:00:00Z",
        message: "",
        models: [{ id: "deepseek/deepseek-v4-flash-0731", label: "DeepSeek V4 Flash", context_window: 1_000_000 }],
      }),
    },
  };
  const srv = http.createServer(async (req, res) => {
    if (!(await handleWelcome(deps, req, res))) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  try {
    const res = await fetch(`${base}/mission/api/welcome/models?provider=nous`);
    assert.equal(res.status, 200);
    assert.match(fs.readFileSync(path.join(dir, "agents", "overlord.toml"), "utf8"), /model = "Deepseek v4\.1 flash"/);
  } finally {
    srv.close();
  }
});

test("R33 card 5: GET /mission/api/welcome reports isolation state and PUT /mission/api/welcome/isolation writes file + ledger", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "welcome-iso-"));
  const isoFile = path.join(dir, "trellis", "isolation");
  const ledgerEvents: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  let coreIsolation = "on";
  const isolation = createIsolationController({
    filePath: isoFile,
    coreCall: async (method, params) => {
      if (method === "core.hello") return { isolation: coreIsolation } as never;
      if (method === "ledger.append") {
        const evs = (params as { events: Array<{ kind: string; payload: Record<string, unknown> }> }).events;
        ledgerEvents.push(...evs);
        return [{ event_id: "ev-1" }] as never;
      }
      throw new Error(`unexpected ${method}`);
    },
  });
  const welcome = createWelcome({ configDir: dir, stateDir: dir });
  const flow = createFlow({
    welcomeDone: async () => false,
    setupComplete: async () => false,
    missionId: async () => null,
    team: async () => ({ size: 0, joined: 0 }),
    machinesOnline: async () => 0,
  });
  const deps = {
    welcome,
    flow,
    isolation,
    owner: (r: http.IncomingMessage) => (typeof r.headers["trellis-login"] === "string" ? r.headers["trellis-login"] : null),
  };
  const srv = http.createServer(async (req, res) => {
    if (!(await handleWelcome(deps, req, res))) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  try {
    const g1 = await (await fetch(`${base}/mission/api/welcome`)).json() as { isolation: { state: string; configured: string } };
    assert.deepEqual(g1.isolation, { state: "on", configured: "auto" });

    const unauth = await fetch(`${base}/mission/api/welcome/isolation`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "off" }),
    });
    assert.equal(unauth.status, 401);

    const put = await fetch(`${base}/mission/api/welcome/isolation`, {
      method: "PUT",
      headers: { "trellis-login": "ada", "content-type": "application/json" },
      body: JSON.stringify({ mode: "off" }),
    });
    assert.equal(put.status, 200);
    const body = await put.json() as { state: string; configured: string; restart_required: boolean };
    assert.deepEqual(body, { state: "on", configured: "off", restart_required: true });
    assert.equal(fs.readFileSync(isoFile, "utf8").trim(), "off");
    assert.equal(ledgerEvents.length, 1);
    assert.equal(ledgerEvents[0]?.kind, "isolation.mode");
    assert.equal(ledgerEvents[0]?.payload.mode, "off");
    assert.equal(ledgerEvents[0]?.payload.by, "human:ada");

    coreIsolation = "unavailable";
    const conflict = await fetch(`${base}/mission/api/welcome/isolation`, {
      method: "PUT",
      headers: { "trellis-login": "ada", "content-type": "application/json" },
      body: JSON.stringify({ mode: "on" }),
    });
    assert.equal(conflict.status, 409);
  } finally {
    srv.close();
  }
});

test("K54 c4: checkClaudeCliStatus and GET /mission/api/welcome/claude/status report not installed, not signed in, and ready from a fake CLI", async (t) => {
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-cli-status-"));
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-cli-empty-"));
  t.after(() => {
    fs.rmSync(binDir, { recursive: true, force: true });
    fs.rmSync(emptyDir, { recursive: true, force: true });
  });

  // 1. Not installed
  const notInstalled = await checkClaudeCliStatus({
    env: { PATH: emptyDir, HOME: emptyDir, USERPROFILE: emptyDir },
    includeSystemPrefixes: false,
  });
  assert.equal(notInstalled.state, "not_installed");
  assert.equal(notInstalled.installed, false);
  assert.equal(notInstalled.signed_in, false);
  assert.match(notInstalled.line, /not installed/i);
  assert.match(notInstalled.hint, /npm install -g @anthropic-ai\/claude-code/);

  // Fake CLI script (reads CLAUDE_FAKE_MODE from env)
  const fakeBin = path.join(binDir, process.platform === "win32" ? "claude.cmd" : "claude");
  if (process.platform === "win32") {
    fs.writeFileSync(
      fakeBin,
      `@echo off\r\nif "%1"=="--version" (\r\n  echo 2.1.346 (Claude Code)\r\n  exit /b 0\r\n)\r\nif "%CLAUDE_FAKE_MODE%"=="ready" (\r\n  echo {"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max","apiProvider":"firstParty"}\r\n  exit /b 0\r\n)\r\necho {"loggedIn":false,"authMethod":"none"}\r\nexit /b 1\r\n`,
    );
  } else {
    fs.writeFileSync(
      fakeBin,
      `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "2.1.346 (Claude Code)"
  exit 0
fi
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then
  if [ -n "$ANTHROPIC_API_KEY" ]; then
    echo "ANTHROPIC_API_KEY must be scrubbed" >&2
    exit 2
  fi
  if [ "$CLAUDE_FAKE_MODE" = "ready" ]; then
    echo '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max","apiProvider":"firstParty"}'
    exit 0
  fi
  if [ "$CLAUDE_FAKE_MODE" = "metered" ]; then
    echo '{"loggedIn":true,"authMethod":"api_key","apiProvider":"firstParty"}'
    exit 0
  fi
  echo '{"loggedIn":false,"authMethod":"none"}'
  exit 1
fi
exit 2
`,
      { mode: 0o755 },
    );
  }

  // 2. Installed, not signed in
  const loggedOut = await checkClaudeCliStatus({
    command: fakeBin,
    env: { PATH: binDir, HOME: emptyDir, ANTHROPIC_API_KEY: "sk-ant-should-scrub", CLAUDE_FAKE_MODE: "out" },
  });
  assert.equal(loggedOut.state, "not_signed_in");
  assert.equal(loggedOut.installed, true);
  assert.equal(loggedOut.signed_in, false);
  assert.equal(loggedOut.version, "2.1.346");
  assert.match(loggedOut.line, /not signed in/i);
  // cs1a: the hint says why the owner's own sign-in does not count (cs0 Verdict wording)
  assert.equal(loggedOut.hint, "Claude is not signed in for Kheira yet. Kheira runs as its own Windows account, so your own Claude sign-in on this PC does not count.");

  // 3. Installed, metered API key instead of subscription
  if (process.platform !== "win32") {
    const metered = await checkClaudeCliStatus({
      command: fakeBin,
      env: { PATH: binDir, HOME: emptyDir, CLAUDE_FAKE_MODE: "metered" },
    });
    assert.equal(metered.state, "not_signed_in");
    assert.equal(metered.signed_in, false);
    assert.match(metered.line, /API key|cloud backend/i);
    assert.equal(metered.hint, "Claude is not signed in for Kheira yet. Kheira runs as its own Windows account, so your own Claude sign-in on this PC does not count.");
  }

  // 4. Ready
  const ready = await checkClaudeCliStatus({
    command: fakeBin,
    env: { PATH: binDir, HOME: emptyDir, ANTHROPIC_API_KEY: "sk-ant-should-scrub", CLAUDE_FAKE_MODE: "ready" },
  });
  assert.equal(ready.state, "ready");
  assert.equal(ready.installed, true);
  assert.equal(ready.signed_in, true);
  assert.equal(ready.version, "2.1.346");
  assert.equal(ready.plan, "Claude Max");
  assert.match(ready.line, /Ready.*Claude Max.*2\.1\.346/);
  assert.equal(
    ready.hint,
    "Signed in to Claude (Claude Max). Chat, missions and the planner use this sign-in. Kheira does not keep your password or token; Claude Code keeps the sign-in on this PC.",
  );

  // 5. HTTP route GET /mission/api/welcome/claude/status via handleWelcome
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "welcome-claude-route-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const welcome = createWelcome({ configDir: dir, stateDir: dir });
  const flow = createFlow({
    welcomeDone: async () => false,
    setupComplete: async () => false,
    missionId: async () => null,
    team: async () => ({ size: 0, joined: 0 }),
    machinesOnline: async () => 0,
  });
  const deps = { welcome, flow, owner: () => "ada", claudeStatus: async () => ready };
  const srv = http.createServer(async (req, res) => {
    if (!(await handleWelcome(deps, req, res))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const res = await fetch(`${base}/mission/api/welcome/claude/status`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { state: string; version: string; plan: string };
  assert.deepEqual([body.state, body.version, body.plan], ["ready", "2.1.346", "Claude Max"]);
});

test("V13J PUT /mission/api/welcome passes reasoning_effort through, GET shows it, absent keeps it, invalid is refused", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "welcome-api-v13j-"));
  const welcome = createWelcome({ configDir: dir, stateDir: dir });
  const flow = createFlow({
    welcomeDone: async () => false,
    setupComplete: async () => false,
    missionId: async () => null,
    team: async () => ({ size: 0, joined: 0 }),
    machinesOnline: async () => 0,
  });
  const srv = http.createServer(async (req, res) => {
    if (!(await handleWelcome({ welcome, flow, owner: () => "ada" }, req, res))) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/mission/api/welcome`;
  const model = "deepseek/deepseek-v4-flash-0731";
  const put = (extra: Record<string, unknown>) =>
    fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Ada", provider: "nous", model, ...extra }) });
  const effort = async () => ((await (await fetch(url)).json()) as { reasoning_efforts?: Record<string, string> }).reasoning_efforts?.[model];
  try {
    assert.equal((await put({ reasoning_effort: "high" })).status, 200);
    assert.match(fs.readFileSync(path.join(dir, "models.toml"), "utf8"), /^reasoning_effort = "high"$/m);
    assert.equal(await effort(), "high");
    assert.equal((await put({})).status, 200);
    assert.equal(await effort(), "high");
    const before = fs.readFileSync(path.join(dir, "models.toml"), "utf8");
    const bad = await put({ reasoning_effort: "turbo" });
    assert.equal(bad.status, 400);
    const err = ((await bad.json()) as { error: { code: string; message: string } }).error;
    assert.deepEqual([err.code, err.message], ["E_BAD_REQUEST", "Reasoning effort must be Default, Low, Medium or High."]);
    assert.equal(fs.readFileSync(path.join(dir, "models.toml"), "utf8"), before);
    assert.equal((await put({ reasoning_effort: "" })).status, 200);
    assert.equal(await effort(), "");
    assert.doesNotMatch(fs.readFileSync(path.join(dir, "models.toml"), "utf8"), /reasoning/);
  } finally {
    srv.close();
  }
});

test("cs1a: Claude sign-in routes refuse an empty code, answer idle on a cancel with nothing running, and 405 other methods", async (t) => {
  const calls: string[] = [];
  const claudeLogin = {
    running: () => false,
    start: async () => (calls.push("start"), { state: "waiting_code" as const, url: "https://claude.ai/oauth/authorize?x=1" }),
    submit: async (code: string) => {
      calls.push(`submit:${code}`);
      throw new Error("not reached");
    },
    cancel: async () => (calls.push("cancel"), false),
  };
  const srv = http.createServer(async (req, res) => {
    const deps = { welcome: {} as never, flow: { get: async () => ({}) as never }, owner: () => "ada", claudeLogin };
    if (!(await handleWelcome(deps, req, res))) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}/mission/api/welcome/claude`;
  for (const body of ["{}", '{"code":"   "}', '{"code":"a\\nb"}']) {
    const res = await fetch(`${base}/login/code`, { method: "POST", headers: { "content-type": "application/json" }, body });
    assert.equal(res.status, 400, body);
    assert.equal(((await res.json()) as { error: { message: string } }).error.message, "Paste the code Claude showed you.");
  }
  const del = await fetch(`${base}/login`, { method: "DELETE" });
  assert.deepEqual([del.status, await del.json()], [200, { state: "idle" }]);
  assert.equal((await fetch(`${base}/login`, { method: "GET" })).status, 405);
  assert.deepEqual(calls, ["cancel"]);
});

/** A claude that answers --version and auth status, and records the PATH it got next to itself. */
function writeClaude(file: string, version: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `#!/bin/sh
printf '%s' "$PATH" > "${file}.path"
if [ "$1" = "--version" ]; then echo "${version} (Claude Code)"; exit 0; fi
echo '{"loggedIn":false,"authMethod":"none"}'
exit 1
`,
    { mode: 0o755 },
  );
}

test("ax2: with an own folder the newest copy there answers the status check, never the claude on PATH or in a home folder", { skip: process.platform === "win32" }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "claude-own-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const user = path.join(root, "user");
  const home = path.join(root, "home");
  const own = { dir: path.join(root, "own"), path: "/usr/bin:/bin" };
  writeClaude(path.join(user, "claude"), "9.9.9");
  writeClaude(path.join(home, ".local/bin/claude"), "9.9.8");
  const env = { PATH: `${user}:/usr/bin:/bin`, Path: user, HOME: home };

  // no copy yet: nothing is started, and the owner reads that Claude Code is there
  const none = await checkClaudeCliStatus({ env, own, includeSystemPrefixes: false });
  assert.equal(none.state, "not_installed");
  assert.equal(none.line, "Claude Code is installed, but Kheira has not made its own copy of it yet.");
  assert.match(none.hint, /by itself/);
  await assert.rejects(createClaudeLoginRunner({ env, own, includeSystemPrefixes: false, log: () => {} }).start(), /has not made its own copy/);

  for (const v of ["2.1.99", "2.1.351", "2.1.350"]) writeClaude(path.join(own.dir, `claude-${v}.exe`), v);
  writeClaude(path.join(own.dir, "new-123.exe"), "9.9.7"); // a copy that is not checked yet
  const got = await checkClaudeCliStatus({ env, own, includeSystemPrefixes: false });
  assert.equal(got.version, "2.1.351");
  assert.equal(fs.readFileSync(path.join(own.dir, "claude-2.1.351.exe.path"), "utf8"), own.path);
  for (const f of [path.join(user, "claude"), path.join(home, ".local/bin/claude"), path.join(own.dir, "new-123.exe")]) {
    assert.equal(fs.existsSync(`${f}.path`), false, `${f} was started`);
  }

  // not installed at all: the same words as without an own folder
  const bare = { env: { PATH: root, HOME: root }, includeSystemPrefixes: false };
  const missing = await checkClaudeCliStatus({ ...bare, own: { dir: path.join(root, "nothing"), path: own.path } });
  assert.deepEqual(missing, await checkClaudeCliStatus({ ...bare, own: null }));

  // a user-level install keeps the claude on PATH, and its PATH
  const plain = await checkClaudeCliStatus({ env, own: null, includeSystemPrefixes: false });
  assert.equal(plain.version, "9.9.9");
  assert.equal(fs.readFileSync(path.join(user, "claude.path"), "utf8"), env.PATH);
});

test("ax2: only the Windows system account has an own folder; folder and PATH are the ones of the core", () => {
  const profile = "C:\\WINDOWS\\system32\\config\\systemprofile";
  // the same two values as core/internal/claudebridge/own_test.go TestOwnFolderAndPATH
  assert.deepEqual(ownClaude("win32", profile, {}), {
    dir: "C:\\Program Files\\Trellis\\claude",
    path: "C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem;C:\\Windows\\System32\\WindowsPowerShell\\v1.0;C:\\Windows\\System32\\OpenSSH",
  });
  assert.deepEqual(ownClaude("win32", profile, { ProgramFiles: "D:\\PF", SystemRoot: "D:\\Win" })?.dir, "D:\\PF\\Trellis\\claude");
  assert.equal(ownClaude("win32", "C:\\Users\\ada", {}), null);
  assert.equal(ownClaude("win32", "", {}), null);
  assert.equal(ownClaude("linux", "/root", {}), null);
  if (process.platform !== "win32") assert.equal(ownClaude(), null);
});
