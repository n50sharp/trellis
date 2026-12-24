// v1.3.2 cs1a (harness docs/v1.3.2/cs0-claude-signin.md option A2, '## Cards' tests a-e): the Claude sign-in runner
// against a fake `claude` that prints the lines of cs0 Evidence 17 and writes a marker file when it reads a code.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createClaudeLoginRunner } from "./claude_login.ts";
import { checkClaudeCliStatus, handleWelcome } from "./api.ts";
import type { Welcome } from "./welcome.ts";
import type { FlowState } from "./flow.ts";

const LINK = "https://claude.ai/oauth/authorize?code=true&client_id=fake-client&state=s1";

/** A fake `claude`: `auth login` prints Evidence 17 (the link split over two writes), reads one code from stdin. */
function makeFakeClaude(t: { after(fn: () => void): void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-login-fake-"));
  const home = path.join(dir, "home");
  fs.mkdirSync(home);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = path.join(dir, "fake.mjs");
  fs.writeFileSync(
    script,
    `import fs from "node:fs";
import path from "node:path";
const dir = ${JSON.stringify(dir)};
const args = process.argv.slice(2);
const pick = () => Object.fromEntries(Object.entries(process.env)
  .filter(([k]) => /^(ANTHROPIC_|CLAUDE_CODE_)/i.test(k) || /^(HOME|USERPROFILE|CLAUDE_CONFIG_DIR)$/i.test(k)).sort());
fs.appendFileSync(path.join(dir, "calls.log"), JSON.stringify(args) + "\\n");
if (args[0] === "--version") { console.log("2.1.346 (Claude Code)"); process.exit(0); }
if (args[0] === "auth" && args[1] === "status") {
  fs.writeFileSync(path.join(dir, "env-status.json"), JSON.stringify(pick()));
  if (fs.existsSync(path.join(dir, "signed-in"))) {
    console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "max", apiProvider: "firstParty" }));
    process.exit(0);
  }
  console.log(JSON.stringify({ loggedIn: false, authMethod: "none" }));
  process.exit(1);
}
if (args[0] === "auth" && args[1] === "login") {
  fs.writeFileSync(path.join(dir, "env-login.json"), JSON.stringify(pick()));
  fs.writeFileSync(path.join(dir, "login.pid"), String(process.pid));
  process.stdout.write("Opening browser to sign in\\u2026\\nIf the browser didn't open, visit:\\n${LINK.slice(0, 30)}");
  setTimeout(() => process.stdout.write(${JSON.stringify(LINK.slice(30))} + "\\nPaste code here if prompted > "), 50);
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (d) => { buf += d; });
  process.stdin.on("end", () => {
    const code = buf.trim();
    fs.writeFileSync(path.join(dir, "code-read"), code);
    if (code === "good-code") {
      fs.writeFileSync(path.join(dir, "signed-in"), "1");
      console.log("Login successful.");
      process.exit(0);
    }
    console.log("OAuth error: Invalid code");
    process.exit(1);
  });
} else {
  process.exit(2);
}
`,
  );
  const bin = path.join(dir, process.platform === "win32" ? "claude.cmd" : "claude");
  if (process.platform === "win32") {
    fs.writeFileSync(bin, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
  } else {
    fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    ANTHROPIC_API_KEY: "sk-ant-must-be-scrubbed",
    CLAUDE_CODE_OAUTH_TOKEN: "oat-must-be-scrubbed",
  };
  delete env.CLAUDE_CONFIG_DIR;
  const read = (name: string) => fs.readFileSync(path.join(dir, name), "utf8");
  const exists = (name: string) => fs.existsSync(path.join(dir, name));
  return { dir, home, bin, env, read, exists };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(cond: () => boolean, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return cond();
}

test("cs1a (a)(b)(c)(d): start returns the link, the code reaches claude's stdin, status turns ready, same env, code never logged", async (t) => {
  const fake = makeFakeClaude(t);
  const logs: string[] = [];
  const runner = createClaudeLoginRunner({ command: fake.bin, env: fake.env, log: (l) => logs.push(l) });

  const started = await runner.start();
  assert.deepEqual(started, { state: "waiting_code", url: LINK });
  assert.deepEqual(JSON.parse(fake.read("calls.log").trim().split("\n")[0]!), ["auth", "login", "--claudeai"]);
  assert.equal(runner.running(), true);

  const done = await runner.submit("  good-code \n");
  assert.equal(fake.read("code-read"), "good-code");
  assert.equal(done.state, "signed_in");
  assert.equal(done.line, "Ready (Claude Max, Claude Code 2.1.346)");
  assert.equal(done.status.state, "ready");
  assert.equal(runner.running(), false);

  // (c) the runner and the status check see the same env: no inherited ANTHROPIC_* / CLAUDE_CODE_*, same HOME/USERPROFILE
  const loginEnv = JSON.parse(fake.read("env-login.json")) as Record<string, string>;
  const statusEnv = JSON.parse(fake.read("env-status.json")) as Record<string, string>;
  assert.deepEqual(loginEnv, statusEnv);
  assert.equal(loginEnv.HOME, fake.home);
  assert.equal(loginEnv.USERPROFILE, fake.home);
  assert.equal(loginEnv.ANTHROPIC_API_KEY, undefined);
  assert.equal(loginEnv.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(loginEnv.CLAUDE_CONFIG_DIR, undefined);

  // (d) only start, url-shown, done(rc) are logged; never the code
  assert.deepEqual(logs, ["claude sign-in: start", "claude sign-in: url-shown", "claude sign-in: done(rc=0)"]);
  assert.ok(!logs.join("\n").includes("good-code"));
});

test("cs1a: a wrong code fails with the plain line and status stays not signed in", async (t) => {
  const fake = makeFakeClaude(t);
  const logs: string[] = [];
  const runner = createClaudeLoginRunner({ command: fake.bin, env: fake.env, log: (l) => logs.push(l) });
  await runner.start();
  const done = await runner.submit("bad-code");
  assert.equal(fake.read("code-read"), "bad-code");
  assert.deepEqual([done.state, done.line], ["failed", "That code did not work. Codes work once and only for a few minutes. Start again."]);
  assert.equal(done.status.state, "not_signed_in");
  assert.ok(!logs.join("\n").includes("bad-code"));
  assert.ok(!fake.exists("signed-in"));
});

test("cs1a (e): one sign-in at a time; cancel kills claude; a code after cancel is refused", async (t) => {
  const fake = makeFakeClaude(t);
  const runner = createClaudeLoginRunner({ command: fake.bin, env: fake.env, log: () => {} });
  await runner.start();
  const pid = Number(fake.read("login.pid"));
  assert.ok(alive(pid));
  await assert.rejects(runner.start(), (e: { status?: number }) => e.status === 409);
  assert.equal(await runner.cancel(), true);
  assert.ok(await waitFor(() => !alive(pid)), "claude still runs after cancel");
  assert.equal(runner.running(), false);
  assert.equal(await runner.cancel(), false);
  await assert.rejects(runner.submit("good-code"), (e: { status?: number }) => e.status === 409);
  assert.ok(!fake.exists("code-read"));
});

test("cs1a (e): the timeout kills claude, logs timeout, and a late code is told to start again", async (t) => {
  const fake = makeFakeClaude(t);
  const logs: string[] = [];
  const runner = createClaudeLoginRunner({ command: fake.bin, env: fake.env, timeoutMs: 400, log: (l) => logs.push(l) });
  await runner.start();
  const pid = Number(fake.read("login.pid"));
  assert.ok(await waitFor(() => !alive(pid)), "claude still runs after the timeout");
  assert.ok(await waitFor(() => !runner.running()));
  assert.ok(logs.includes("claude sign-in: timeout"), logs.join(" | "));
  await assert.rejects(runner.submit("good-code"), (e: { status?: number; message?: string }) =>
    e.status === 409 && e.message === "The sign-in timed out. Start again.");
  // a new start works after the timeout
  const again = await runner.start();
  assert.equal(again.url, LINK);
  await runner.cancel();
});

test("cs1a: Welcome routes start, take the code, cancel; owner only; 409 while one runs", async (t) => {
  const fake = makeFakeClaude(t);
  const runner = createClaudeLoginRunner({ command: fake.bin, env: fake.env, log: () => {} });
  const deps = {
    welcome: {} as unknown as Welcome,
    flow: { get: async () => ({}) as FlowState },
    owner: (r: http.IncomingMessage) => (typeof r.headers["trellis-login"] === "string" ? r.headers["trellis-login"] : null),
    claudeLogin: runner,
    claudeStatus: () => checkClaudeCliStatus({ command: fake.bin, env: fake.env }),
  };
  const srv = http.createServer(async (req, res) => {
    if (!(await handleWelcome(deps, req, res))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}/mission/api/welcome/claude`;
  const owner = { "trellis-login": "ada", "content-type": "application/json" };

  assert.equal((await fetch(`${base}/login`, { method: "POST" })).status, 401);
  assert.equal(runner.running(), false);

  const start = await fetch(`${base}/login`, { method: "POST", headers: owner });
  assert.equal(start.status, 200);
  assert.deepEqual(await start.json(), { state: "waiting_code", url: LINK });
  assert.equal((await fetch(`${base}/login`, { method: "POST", headers: owner })).status, 409);
  assert.equal((await fetch(`${base}/login/code`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"code":"good-code"}' })).status, 401);

  const code = await fetch(`${base}/login/code`, { method: "POST", headers: owner, body: JSON.stringify({ code: "good-code" }) });
  assert.equal(code.status, 200);
  const body = (await code.json()) as { state: string; line: string };
  assert.deepEqual([body.state, body.line], ["signed_in", "Ready (Claude Max, Claude Code 2.1.346)"]);
  assert.equal(fake.read("code-read"), "good-code");
  const status = (await (await fetch(`${base}/status`)).json()) as { state: string; plan: string };
  assert.deepEqual([status.state, status.plan], ["ready", "Claude Max"]);

  // start again, then cancel with DELETE: the process is gone
  assert.equal((await fetch(`${base}/login`, { method: "POST", headers: owner })).status, 200);
  const pid = Number(fake.read("login.pid"));
  const del = await fetch(`${base}/login`, { method: "DELETE", headers: owner });
  assert.equal(del.status, 200);
  assert.deepEqual(await del.json(), { state: "cancelled" });
  assert.ok(await waitFor(() => !alive(pid)), "claude still runs after DELETE");
});

test("ax2: with an own folder the sign-in runs the own copy with its PATH, not the claude on PATH", { skip: process.platform === "win32" }, async (t) => {
  const fake = makeFakeClaude(t);
  const own = { dir: path.join(fake.dir, "own"), path: "/usr/bin:/bin" };
  fs.mkdirSync(own.dir);
  const copy = path.join(own.dir, "claude-2.1.351.exe");
  fs.writeFileSync(copy, `#!/bin/sh\nprintf '%s' "$PATH" > "${copy}.path"\nexec "${fake.bin}" "$@"\n`, { mode: 0o755 });
  const user = path.join(fake.dir, "user");
  fs.mkdirSync(user);
  fs.writeFileSync(path.join(user, "claude"), `#!/bin/sh\ntouch "${user}/started"\nexit 1\n`, { mode: 0o755 });
  const runner = createClaudeLoginRunner({ env: { ...fake.env, PATH: `${user}:/usr/bin:/bin` }, own, log: () => {} });
  assert.deepEqual(await runner.start(), { state: "waiting_code", url: LINK });
  assert.equal((await runner.submit("good-code")).state, "signed_in");
  assert.equal(fs.readFileSync(`${copy}.path`, "utf8"), own.path);
  assert.equal(fs.existsSync(path.join(user, "started")), false);
});
