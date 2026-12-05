// R123: chat commands /new /stop /steer /btw. Unit tests of commands.ts, then createAssist.command through handleAssist
// (POST /mission/api/assist/command) while a plain ask is still blocked.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { btwPrompt, parseChatCommand, PendingSteers, runChatCommand, type ChatControlPorts } from "./commands.ts";
import { createAssist, type AssistControl, type AssistDeps } from "./assist.ts";
import { handleAssist } from "./api.ts";
import type { ChatApprovals } from "./approvals.ts";

// ---- parseChatCommand
test("parseChatCommand: known commands, case-insensitive, arg trimmed", () => {
  assert.deepEqual(parseChatCommand("/stop"), { name: "stop", arg: "" });
  assert.deepEqual(parseChatCommand("/STEER  use blue "), { name: "steer", arg: "use blue" });
  assert.deepEqual(parseChatCommand("/btw what now?"), { name: "btw", arg: "what now?" });
  assert.deepEqual(parseChatCommand("/steer"), { name: "steer", arg: "" });
  assert.deepEqual(parseChatCommand("/new"), { name: "new", arg: "" });
});
test("parseChatCommand: unknown /word, slash not at the start, non-string are normal text", () => {
  assert.equal(parseChatCommand("/foo bar"), null);
  assert.equal(parseChatCommand("hello /stop"), null);
  assert.equal(parseChatCommand("hello"), null);
  assert.equal(parseChatCommand(undefined), null);
  assert.equal(parseChatCommand(42), null);
});

// ---- runChatCommand
function ports(o: Partial<ChatControlPorts> = {}): ChatControlPorts & { closed: number } {
  const p = { closed: 0, running: () => false, transcript: () => [], ...o } as ChatControlPorts & { closed: number };
  const inner = o.closeApprovals;
  p.closeApprovals = () => { p.closed++; inner?.(); };
  return p;
}
test("stop closes approvals and reports stopped true / false", async () => {
  const a = ports({ running: () => true, cancel: async () => true });
  const r = await runChatCommand({ name: "stop", arg: "" }, a);
  assert.equal(r.kind, "stop");
  assert.equal(r.stopped, true);
  assert.equal(a.closed, 1);
  const b = ports({ running: () => false, cancel: async () => false });
  const r2 = await runChatCommand({ name: "stop", arg: "" }, b);
  assert.equal(r2.stopped, false);
  assert.equal(b.closed, 1);
  const c = ports({ running: () => false, cancel: async () => { throw new Error("x"); } });
  assert.equal((await runChatCommand({ name: "stop", arg: "" }, c)).stopped, false);
});
test("steer with a steer port: queued steer, say `steering: <text>`", async () => {
  const seen: string[][] = [];
  const p = ports({ steer: async (t, by) => (seen.push([t, by]), "steer") });
  const r = await runChatCommand({ name: "steer", arg: "use blue" }, p, { by: "ana" });
  assert.deepEqual(seen, [["use blue", "ana"]]);
  assert.equal(r.say, "steering: use blue");
  assert.equal(r.queued, "steer");
});
test("steer with no port goes to PendingSteers; take() prefixes the next prompt then empties", async () => {
  const pending = new PendingSteers();
  const r = await runChatCommand({ name: "steer", arg: "check footer" }, ports(), { pending });
  assert.ok(r.say.endsWith("(kept for the next turn)"), r.say);
  assert.equal(r.queued, "follow_up");
  assert.equal(pending.size, 1);
  const t = pending.take();
  assert.ok(t.includes("check footer"));
  assert.equal(pending.size, 0);
  assert.equal(pending.take(), "");
  const r2 = await runChatCommand({ name: "steer", arg: "x" }, ports({ steer: async () => "follow_up" }));
  assert.ok(r2.say.endsWith("(kept for the next turn)"));
});
test("btw uses ports.btw, else ports.sideTurn with a transcript prompt that leaves out side lines", async () => {
  const viaBtw = await runChatCommand({ name: "btw", arg: "why?" }, ports({ btw: async (q) => `A:${q}`, sideTurn: async () => "no" }));
  assert.deepEqual([viaBtw.kind, viaBtw.say, viaBtw.side], ["btw", "A:why?", true]);
  let prompt = "";
  const r = await runChatCommand(
    { name: "btw", arg: "why?" },
    ports({
      sideTurn: async (p) => ((prompt = p), "  short  "),
      transcript: () => [
        { role: "owner", text: "build the report" },
        { role: "agent", text: "working on it" },
        { role: "owner", text: "/btw old side q", side: true },
        { role: "agent", text: "old side answer", side: true },
      ],
    }),
  );
  assert.equal(r.say, "short");
  assert.ok(prompt.includes("build the report") && prompt.includes("working on it") && prompt.includes("why?"));
  assert.ok(!prompt.includes("old side"));
  assert.equal(btwPrompt([], "q").includes("(nothing yet)"), true);
});
test("empty arg for steer / btw is kind usage; btw failures are said, not thrown", async () => {
  assert.equal((await runChatCommand({ name: "steer", arg: "" }, ports())).kind, "usage");
  assert.equal((await runChatCommand({ name: "btw", arg: "" }, ports())).kind, "usage");
  const r = await runChatCommand({ name: "btw", arg: "q" }, ports({ btw: async () => { throw new Error("boom"); } }));
  assert.equal(r.kind, "btw");
  assert.ok(r.say.includes("boom"));
  const none = await runChatCommand({ name: "btw", arg: "q" }, ports());
  assert.equal(none.side, true);
});

// ---- createAssist.command through handleAssist
const H = { "content-type": "application/json", "trellis-login": "ana" };
const SID = "s-r123";

async function serve(deps: AssistDeps, approvals?: ChatApprovals) {
  const assist = createAssist(deps);
  const srv = http.createServer(async (req, res) => {
    const ok = await handleAssist(req, res, { assist, owner: (r) => (r.headers["trellis-login"] ? "human:ana" : null), ...(approvals ? { approvals } : {}) });
    if (!ok) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const post = async (p: string, body: unknown, headers: Record<string, string> = H) => {
    const r = await fetch(`${base}${p}`, { method: "POST", headers, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const ask = (text: string) => post("/mission/api/assist", { screen: "team", session_id: SID, text });
  const cmd = (command: string, text?: string, headers?: Record<string, string>) => post("/mission/api/assist/command", { screen: "team", session_id: SID, command, ...(text !== undefined ? { text } : {}) }, headers);
  const hist = async () => ((await (await fetch(`${base}/mission/api/assist?screen=team&session_id=${SID}`, { headers: H })).json()) as any).messages as Array<{ role: string; text: string; side?: boolean }>;
  return { assist, ask, cmd, hist, post, close: () => { srv.closeAllConnections(); srv.close(); } };
}

/** A runTurn whose main turn blocks until released; a `~btw` session answers at once with plain text. */
function blockedTurn() {
  const calls: Array<{ prompt: string; session_id: string }> = [];
  let release: (s: string) => void = () => undefined;
  let started = false;
  const runTurn: NonNullable<AssistDeps["runTurn"]> = (prompt, o) => {
    calls.push({ prompt, session_id: o.session_id });
    if (o.session_id.endsWith("~btw")) return Promise.resolve("btw side reply");
    if (!started) {
      started = true;
      return new Promise<string>((r) => { release = r; });
    }
    return Promise.resolve('{"say":"second","patch":null}');
  };
  const untilStarted = async () => { for (let i = 0; i < 200 && !started; i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(started, "main turn started"); };
  return { runTurn, calls, release: (s: string) => release(s), untilStarted };
}
const ANSWER = (s: string) => JSON.stringify({ say: s, patch: null });

test("steer while a turn runs: 200 steering line, control.steer got (session_id, text, by)", async () => {
  const t = blockedTurn();
  const got: unknown[][] = [];
  const control: AssistControl = { steer: async (sid, text, by) => (got.push([sid, text, by]), "steer") };
  const s = await serve({ runTurn: t.runTurn, control });
  try {
    const asking = s.ask("long job");
    await t.untilStarted();
    const r = await s.cmd("steer", "use blue");
    assert.equal(r.status, 200);
    assert.equal(r.body.say, "steering: use blue");
    assert.deepEqual(got, [[SID, "use blue", "ana"]]);
    t.release(ANSWER("done"));
    assert.equal((await asking).status, 200);
  } finally { s.close(); }
});

test("btw while a turn runs: answered at once via control.btw; main prompts and later asks never see it; history keeps side flags", async () => {
  const t = blockedTurn();
  const qs: string[][] = [];
  const control: AssistControl = { btw: async (sid, q) => (qs.push([sid, q]), "zebra answer") };
  const s = await serve({ runTurn: t.runTurn, control, sessionFallback: true });
  try {
    const asking = s.ask("long job");
    await t.untilStarted();
    const r = await s.cmd("btw", "which colour zebra?");
    assert.equal(r.status, 200);
    assert.equal(r.body.say, "zebra answer");
    assert.equal(r.body.side, true);
    assert.deepEqual(qs, [[SID, "which colour zebra?"]]);
    assert.equal(t.calls.length, 1, "no extra runTurn with control.btw");
    t.release(ANSWER("done"));
    await asking;
    const h = await s.hist();
    const sides = h.filter((m) => m.side);
    assert.deepEqual(sides.map((m) => [m.role, m.side]), [["owner", true], ["agent", true]]);
    assert.ok(sides[0]!.text.includes("which colour zebra?"));
    assert.equal(sides[1]!.text, "zebra answer");
    assert.equal((await s.ask("and now")).status, 200);
    for (const c of t.calls) assert.ok(!c.prompt.includes("zebra"), `prompt leaked btw: ${c.session_id}`);
  } finally { s.close(); }
});

test("btw without control: runTurn in a session ending ~btw with the chat so far; main turn unaffected", async () => {
  const t = blockedTurn();
  const s = await serve({ runTurn: t.runTurn, sessionFallback: true });
  try {
    const asking = s.ask("long job");
    await t.untilStarted();
    const r = await s.cmd("btw", "which colour zebra?");
    assert.equal(r.status, 200);
    assert.equal(r.body.say, "btw side reply");
    const side = t.calls.find((c) => c.session_id.endsWith("~btw"))!;
    assert.ok(side, "side turn ran");
    assert.ok(side.prompt.includes("long job"), "chat so far in the side prompt");
    assert.ok(side.prompt.includes("which colour zebra?"));
    assert.ok(!t.calls.filter((c) => !c.session_id.endsWith("~btw")).some((c) => c.prompt.includes("zebra")));
    t.release(ANSWER("done"));
    await asking;
    await s.ask("and now");
    assert.ok(!t.calls.filter((c) => !c.session_id.endsWith("~btw")).some((c) => c.prompt.includes("zebra") || c.prompt.includes("btw side reply")));
    const h = await s.hist();
    assert.equal(h.filter((m) => m.side).length, 2);
  } finally { s.close(); }
});

test("stop while a turn runs: control.cancel and approvals.cancelAll called; the late answer is dropped", async () => {
  const t = blockedTurn();
  const cancels: string[] = [];
  const control: AssistControl = { cancel: async (sid) => (cancels.push(sid), true) };
  let all = 0;
  const approvals = { cancelAll: () => (all++, 0), messages: () => [] } as unknown as ChatApprovals;
  const s = await serve({ runTurn: t.runTurn, control }, approvals);
  try {
    const asking = s.ask("long job");
    await t.untilStarted();
    const r = await s.cmd("stop");
    assert.equal(r.status, 200);
    assert.equal(r.body.stopped, true);
    assert.deepEqual(cancels, [SID]);
    assert.equal(all, 1);
    t.release(ANSWER("LATE ANSWER"));
    const a = await asking;
    assert.equal(a.status, 200);
    assert.equal(a.body.say, "Stopped.");
    const h = await s.hist();
    assert.ok(!h.some((m) => m.text.includes("LATE ANSWER")), JSON.stringify(h));
  } finally { s.close(); }
});

test("steer without control: kept, and its text leads the NEXT ask's prompt", async () => {
  const t = blockedTurn();
  const s = await serve({ runTurn: t.runTurn });
  try {
    const asking = s.ask("long job");
    await t.untilStarted();
    const r = await s.cmd("steer", "use blue");
    assert.equal(r.status, 200);
    assert.ok(r.body.say.endsWith("(kept for the next turn)"), r.body.say);
    assert.ok(!t.calls[0]!.prompt.includes("use blue"));
    t.release(ANSWER("done"));
    await asking;
    await s.ask("next");
    assert.ok(t.calls[t.calls.length - 1]!.prompt.includes("use blue"));
    await s.ask("third");
    assert.ok(!t.calls[t.calls.length - 1]!.prompt.includes("use blue"), "taken once");
  } finally { s.close(); }
});

test("command route: no login is 401; bad command is 400", async () => {
  const s = await serve({ runTurn: async () => ANSWER("x") });
  try {
    assert.equal((await s.cmd("stop", undefined, { "content-type": "application/json" })).status, 401);
    const bad = await s.cmd("explode", "x");
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, "E_BAD_REQUEST");
    assert.equal((await s.cmd("new")).status, 400);
  } finally { s.close(); }
});
