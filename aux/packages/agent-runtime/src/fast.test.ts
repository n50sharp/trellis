// R76 JEV fast-decision module tests (card jevcore). Fake fetch only: no network, real JSON, real files.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createFastDecider,
  createFastSettingsReader,
  DEFAULT_FAST_SETTINGS,
  FAST_FLOORS,
  type FastSettings,
} from "./fast.ts";
import { egressPath } from "./fetch.ts";

interface Call { url: string; body: any; headers: Headers }

function fakeFetch(reply: (call: Call, n: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(input), body: JSON.parse(String(init?.body ?? "{}")), headers: new Headers(init?.headers) };
    calls.push(call);
    const signal = init?.signal;
    const r = reply(call, calls.length);
    if (!signal) return r;
    return await new Promise<Response>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason ?? new Error("aborted")), { once: true });
      Promise.resolve(r).then(resolve, reject);
    });
  }) as unknown as typeof fetch;
  return { f, calls };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** A System One reply for the choice question "pick". */
function choiceReply(probs: Record<string, number>, confidence: number, model = "jev-latest", inputTokens = 200) {
  const choice = Object.entries(probs).sort((a, b) => b[1] - a[1])[0]![0];
  return json({ model, usage: { input_tokens: inputTokens, output_tokens: 3 }, answers: { pick: { type: "choice", choice, probabilities: probs, confidence } } });
}

const ON: FastSettings = { ...DEFAULT_FAST_SETTINGS, mode: "on" };
const OPTS = [
  { id: "open-invoices", description: "Opens the invoice queue" },
  { id: "check-build", description: "Checks the latest build" },
];

function mk(over: { settings?: FastSettings; reply?: (c: Call, n: number) => Response | Promise<Response>; now?: () => number; todayFile?: string } = {}) {
  const ff = fakeFetch(over.reply ?? ((_c, _n) => choiceReply({ "open-invoices": 0.95, "check-build": 0.03, none: 0.02 }, 0.97)));
  const events: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const t = { v: new Date(2026, 11, 1, 10, 0, 0).getTime() };
  const d = createFastDecider({
    fetch: ff.f,
    settings: () => over.settings ?? ON,
    append: (kind, payload) => { events.push({ kind, payload }); },
    now: over.now ?? (() => t.v),
    todayFile: over.todayFile,
  });
  return { d, ...ff, events, t };
}

const Q = { use: "route" as const, state: { words: "open the invoices please" }, options: OPTS, question: "Which skill fits what the owner asked?" };

test("a confident answer is returned and audited", async () => {
  const { d, calls, events } = mk();
  const r = await d.choose(Q);
  assert.ok("pick" in r, JSON.stringify(r));
  if ("pick" in r) {
    assert.equal(r.pick, "open-invoices");
    assert.ok(r.confidence >= 0.85);
    assert.ok(r.margin >= 0.15);
    assert.equal(r.model, "jev-latest");
  }
  assert.equal(calls.length, 1);
  assert.equal(events.length, 1);
  assert.equal(events[0]!.kind, "fast_decision");
  assert.equal(events[0]!.payload["outcome"], "acted");
  assert.equal(events[0]!.payload["decided"], "open-invoices");
});

test("the call lands on <profile base>/systemone through the core egress path with the placeholder key", async () => {
  const { d, calls } = mk();
  await d.choose(Q);
  assert.equal(egressPath(calls[0]!.url, "jev"), "/egress/jev/systemone");
  assert.equal(calls[0]!.body.model, "jev-latest");
  const q = calls[0]!.body.questions.pick;
  assert.equal(q.type, "choice");
  assert.deepEqual(Object.keys(q.criteria).sort(), ["check-build", "none", "open-invoices"]);
  assert.equal(calls[0]!.body.images, undefined);
  assert.equal(calls[0]!.body.assets, undefined);
});

test("a 'none' pick, low confidence and a small margin all fall back", async () => {
  const none = mk({ reply: () => choiceReply({ none: 0.95, "open-invoices": 0.03, "check-build": 0.02 }, 0.97) });
  assert.deepEqual(await none.d.choose(Q), { fallback: "none" });
  const low = mk({ reply: () => choiceReply({ "open-invoices": 0.9, "check-build": 0.05, none: 0.05 }, 0.7) });
  assert.deepEqual(await low.d.choose(Q), { fallback: "low_confidence" });
  const close = mk({ reply: () => choiceReply({ "open-invoices": 0.5, "check-build": 0.45, none: 0.05 }, 0.95) });
  assert.deepEqual(await close.d.choose(Q), { fallback: "small_margin" });
  for (const m of [none, low, close]) {
    assert.equal(m.events.length, 1);
    assert.equal(m.events[0]!.payload["outcome"], "fell_back");
  }
});

test("a timeout falls back (1.5 s route, 3 s monitor)", async () => {
  const hang = () => new Promise<Response>(() => {});
  const m = mk({ reply: hang });
  const t0 = Date.now();
  const r = await m.d.choose(Q);
  assert.deepEqual(r, { fallback: "timeout" });
  const took = Date.now() - t0;
  assert.ok(took >= 1400 && took < 2500, `route timeout took ${took}`);
  const t1 = Date.now();
  const r2 = await m.d.yesno({ use: "monitor", state: { a: "b" }, question: "Is the page up?" });
  assert.deepEqual(r2, { fallback: "timeout" });
  const took2 = Date.now() - t1;
  assert.ok(took2 >= 2900 && took2 < 4000, `monitor timeout took ${took2}`);
});

test("malformed replies fall back: wrong option count, unknown option, no answer, junk", async () => {
  const cases: Array<[string, () => Response]> = [
    ["too few", () => choiceReply({ "open-invoices": 0.95, none: 0.05 }, 0.97)],
    ["unknown option", () => choiceReply({ "open-invoices": 0.9, "check-build": 0.05, "rm-rf": 0.05 }, 0.97)],
    ["no answer", () => json({ answers: {} })],
    ["not json shape", () => json({ hello: 1 })],
    ["wrong type", () => json({ answers: { pick: { type: "noul", noul: 0.9 } } })],
  ];
  for (const [name, reply] of cases) {
    const m = mk({ reply });
    assert.deepEqual(await m.d.choose(Q), { fallback: "malformed" }, name);
  }
});

test("429, 5xx and a refused key fall back without throwing", async () => {
  for (const [status, why] of [[429, "rate_limited"], [503, "server_error"], [401, "no_key"], [403, "no_key"]] as const) {
    const m = mk({ reply: () => json({ error: "x" }, status) });
    const r = await m.d.choose(Q);
    assert.deepEqual(r, { fallback: why }, String(status));
  }
  const boom = mk({ reply: () => { throw new Error("socket closed"); } });
  assert.deepEqual(await boom.d.choose(Q), { fallback: "error" });
});

test("bad calls never throw: no options, 'none' as an option id, duplicates, too many", async () => {
  const m = mk();
  assert.deepEqual(await m.d.choose({ ...Q, options: [] }), { fallback: "bad_request" });
  assert.deepEqual(await m.d.choose({ ...Q, options: [{ id: "none", description: "x" }] }), { fallback: "bad_request" });
  assert.deepEqual(await m.d.choose({ ...Q, options: [OPTS[0]!, OPTS[0]!] }), { fallback: "bad_request" });
  const many = Array.from({ length: 255 }, (_, i) => ({ id: `s${i}`, description: "d" }));
  assert.deepEqual(await m.d.choose({ ...Q, options: many }), { fallback: "bad_request" });
  assert.equal(m.calls.length, 0);
});

test("an unknown exact model version in the reply falls back; a known one sets the floor", async () => {
  const unknown = mk({ reply: () => choiceReply({ "open-invoices": 0.95, "check-build": 0.03, none: 0.02 }, 0.97, "jev-9.9") });
  assert.deepEqual(await unknown.d.choose(Q), { fallback: "unknown_model" });
  assert.equal(FAST_FLOORS["jev-latest"], 0.85);
  const known = mk({ reply: () => choiceReply({ "open-invoices": 0.95, "check-build": 0.03, none: 0.02 }, 0.97, "jev-1.14") });
  const r = await known.d.choose(Q);
  assert.ok("pick" in r);
  assert.equal(known.events[0]!.payload["jev_model"], "jev-1.14");
});

test("cap reached: fallback 'cap' with 0 calls until local midnight", async () => {
  // cap 0.50 USD at 0.042 per million tokens: one reply that reports ~12 million tokens spends it.
  const m = mk({ reply: () => choiceReply({ "open-invoices": 0.95, "check-build": 0.03, none: 0.02 }, 0.97, "jev-latest", 12_000_000) });
  const first = await m.d.choose(Q);
  assert.ok("pick" in first);
  assert.ok(m.d.today().costUsd >= 0.5);
  const second = await m.d.choose(Q);
  assert.deepEqual(second, { fallback: "cap" });
  assert.equal(m.calls.length, 1, "no outbound call once the cap is reached");
  m.t.v = new Date(2026, 11, 2, 0, 0, 1).getTime();
  const third = await m.d.choose(Q);
  assert.ok("pick" in third, "a new local day resets the spend");
  assert.equal(m.calls.length, 2);
});

test("secret formats: 0 outbound calls and a 'sensitive' fallback", async () => {
  const bad = [
    "key sk-proj-abcdefghijklmnop1234567890", "ghp_abcdefghijklmnopqrstuvwxyz0123456789", "AKIAIOSFODNN7EXAMPLE",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----", "https://u:pw12345@host.example/x",
    "card 4111 1111 1111 1111", "password: hunter2", "AWS_SECRET_ACCESS_KEY=abcd1234efgh", "Bearer abcdef1234567890abcdef",
    "xoxb-1234567890-abcdefghij", "api_key=abcdef123456", "ssn 123-45-6789", "data:image/png;base64,iVBORw0KGgo",
  ];
  const m = mk();
  for (const s of bad) {
    assert.deepEqual(await m.d.choose({ ...Q, state: { words: s } }), { fallback: "sensitive" }, s);
    assert.deepEqual(await m.d.choose({ ...Q, question: s }), { fallback: "sensitive" }, s);
    assert.deepEqual(await m.d.choose({ ...Q, options: [{ id: "a", description: s }, OPTS[1]!] }), { fallback: "sensitive" }, s);
    assert.deepEqual(await m.d.yesno({ use: "monitor", state: { deep: { list: [s] } }, question: "ok?" }), { fallback: "sensitive" }, s);
  }
  assert.equal(m.calls.length, 0);
});

test("what is sent is redacted: an email never leaves", async () => {
  const m = mk();
  await m.d.choose({ ...Q, state: { words: "open invoices for bob@example.com" } });
  const sent = JSON.stringify(m.calls[0]!.body);
  assert.ok(!sent.includes("bob@example.com"));
  assert.ok(sent.includes("[email]"));
});

test("the ledger payload holds no input text, only ids, numbers and a hash", async () => {
  const m = mk();
  await m.d.choose({ ...Q, state: { words: "open the invoices for acme corp please" }, ids: { mission_id: "m1", task_id: "t1" } });
  const p = m.events[0]!.payload;
  const s = JSON.stringify(p);
  for (const frag of ["acme", "invoices please", "Which skill fits", "Opens the invoice queue", "Checks the latest build"]) {
    assert.ok(!s.includes(frag), `payload leaks ${frag}`);
  }
  assert.match(String(p["state_sha256"]), /^[0-9a-f]{64}$/);
  assert.equal(p["use"], "route");
  assert.equal(p["floor"], 0.85);
  assert.equal(p["mission_id"], "m1");
  assert.equal(p["task_id"], "t1");
  assert.equal(typeof p["latency_ms"], "number");
  assert.equal(typeof p["input_tokens"], "number");
  assert.equal(typeof p["cost_usd"], "number");
  const allowed = new Set(["use", "decided", "confidence", "margin", "floor", "jev_model", "latency_ms", "input_tokens", "cost_usd", "outcome", "fallback_reason", "state_sha256", "mission_id", "task_id", "job_id", "agree"]);
  for (const k of Object.keys(p)) assert.ok(allowed.has(k), `unexpected payload field ${k}`);
});

test("mode off: 0 calls and no event; shadow: calls and marks outcome 'shadow'", async () => {
  const off = mk({ settings: { ...ON, mode: "off" } });
  assert.deepEqual(await off.d.choose(Q), { fallback: "off" });
  assert.deepEqual(await off.d.yesno({ use: "monitor", state: {}, question: "up?" }), { fallback: "off" });
  assert.equal(off.calls.length, 0);
  assert.equal(off.events.length, 0);
  const sh = mk({ settings: { ...ON, mode: "shadow" } });
  const r = await sh.d.choose(Q);
  assert.ok("pick" in r);
  assert.equal(sh.events[0]!.payload["outcome"], "shadow");
});

test("yesno returns the probability of yes", async () => {
  const m = mk({ reply: () => json({ model: "jev-latest", usage: { input_tokens: 50, output_tokens: 1 }, answers: { yes: { type: "noul", noul: 0.91 } } }) });
  const r = await m.d.yesno({ use: "monitor", state: { status: "page loaded" }, question: "Is the page healthy?" });
  assert.ok("p" in r);
  if ("p" in r) assert.equal(r.p, 0.91);
  assert.equal(m.calls[0]!.body.questions.yes.type, "noul");
  const bad = mk({ reply: () => json({ answers: {} }) });
  assert.deepEqual(await bad.d.yesno({ use: "slot", state: {}, question: "ok?" }), { fallback: "malformed" });
});

test("a kind the core refuses is skipped quietly after the first refusal", async () => {
  let appended = 0;
  const ff = fakeFetch(() => choiceReply({ "open-invoices": 0.95, "check-build": 0.03, none: 0.02 }, 0.97));
  const d = createFastDecider({
    fetch: ff.f,
    settings: () => ON,
    append: () => {
      appended++;
      throw Object.assign(new Error("unknown event kind fast_decision"), { code: "E_BAD_REQUEST" });
    },
    now: () => Date.now(),
  });
  assert.ok("pick" in (await d.choose(Q)));
  assert.ok("pick" in (await d.choose(Q)));
  assert.equal(appended, 1, "probe once, then skip");
});

test("today counters track decisions, fell back, average ms and cost; the file survives a restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fast-"));
  const todayFile = join(dir, "fast_today.json");
  const m = mk({ todayFile });
  await m.d.choose(Q);
  await m.d.choose({ ...Q, state: { words: "password: abc" } });
  const t = m.d.today();
  assert.equal(t.decisions, 1);
  assert.equal(t.fellBack, 1);
  assert.equal(t.calls, 1);
  assert.ok(t.costUsd > 0 && t.costUsd < 0.001);
  assert.ok(readFileSync(todayFile, "utf8").includes("decisions"));
  const again = mk({ todayFile });
  assert.equal(again.d.today().decisions, 1);
});

test("settings reader: default off, validates fields, re-reads at most every 5 s", () => {
  const dir = mkdtempSync(join(tmpdir(), "fast-set-"));
  const file = join(dir, "fast.json");
  let now = 1_000_000;
  const rd = createFastSettingsReader({ file, now: () => now });
  assert.deepEqual(rd.get(), DEFAULT_FAST_SETTINGS);
  assert.equal(DEFAULT_FAST_SETTINGS.mode, "off");
  assert.equal(DEFAULT_FAST_SETTINGS.readings, "off");
  assert.equal(DEFAULT_FAST_SETTINGS.provider, "typesafe");
  assert.equal(DEFAULT_FAST_SETTINGS.daily_cap_usd, 0.5);
  writeFileSync(file, JSON.stringify({ mode: "on", provider: "openrouter", daily_cap_usd: 1.25, readings: "reduced" }));
  assert.equal(rd.get().mode, "off", "cached for 5 s");
  now += 5001;
  assert.deepEqual(rd.get(), { mode: "on", provider: "openrouter", daily_cap_usd: 1.25, readings: "reduced" });
  writeFileSync(file, JSON.stringify({ mode: "bogus", provider: "x", daily_cap_usd: -3, readings: 9 }));
  now += 5001;
  assert.deepEqual(rd.get(), DEFAULT_FAST_SETTINGS);
  writeFileSync(file, "{not json");
  now += 5001;
  assert.deepEqual(rd.get(), DEFAULT_FAST_SETTINGS);
});
