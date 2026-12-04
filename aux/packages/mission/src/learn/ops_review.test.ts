// R75-3: verify (one replay each), the review card (works / failed, Keep / Drop / Rename), save as a new version of
// app-driver-<slug> with ops/ and the Watch-me steps. Offline: a fake page fetch, a real skills folder in a temp dir.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { LearnOpsService, reviewText, bumpPatch, type LearnOpsPorts, type StoppedSession } from "./ops_review.ts";
import { bindLearnOps } from "./ops_wire.ts";
import type { ApiSynthesizer } from "./apilearn.ts";
import { exampleArgs, outcomeOf, verifyAll, type PageSession } from "./ops_verify.ts";
import { synthesizeOps, type SynthCall } from "./ops_synth.ts";
import { loadAppOps, parseDriverSkill, ownOriginCheck } from "../../../skills/src/driver.ts";
import { parseSkillText } from "../../../skills/src/loader.ts";
import { PLAIN_REPLY } from "../chat/plain_reply.ts";

const APP = { name: "Flight board", origin: "https://flights.example.test" };
let n = 0;
function call(path_: string, query: Record<string, string>, res: unknown, o: { method?: string; write?: boolean } = {}): SynthCall {
  const u = new URL(`${APP.origin}${path_}`);
  for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
  return { n: ++n, t: 1_700_000_000_000 + n * 1000, method: o.method ?? "GET", url: u.href, host: u.host, path: u.pathname, write: o.write ?? false, status: 200, request: {}, response: { body: JSON.stringify(res) } };
}
const search = (q: string) => ({ data: { flights: [{ number: `${q}1`, status: "on time" }] } });
const stopped = (extra: Partial<StoppedSession> = {}): StoppedSession => ({
  session_id: "la-1",
  pane_id: "p1",
  app: APP,
  reason: "owner",
  capture_ref: "sha256:abc",
  calls: [
    call("/api/flights/search", { q: "ua" }, search("ua")),
    call("/api/flights/search", { q: "dl" }, search("dl")),
    call("/api/gate", { flightNumber: "UA123" }, { gate: "B4" }),
    call("/api/orders", {}, { ok: true }, { method: "POST", write: true }),
  ],
  steps: [
    { index: 0, kind: "type", at: 1_700_000_000_500, text: "ua123", words: 'Type "ua123" into "Flight"' },
    { index: 1, kind: "click", at: 1_700_000_001_500, words: 'Click button "Search"' },
  ],
  ...extra,
});

interface SeenReq {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

/** A page whose fetch() answers by address: the CDP Runtime.evaluate of R75-4's in-page call (op_call.ts), no browser. */
function fakePage(answer: (req: SeenReq) => { status: number; body: string }, seen: SeenReq[] = [], methods: string[] = []): PageSession {
  return {
    send: async (method, params = {}) => {
      methods.push(method);
      const expr = String(params["expression"] ?? "");
      const q = JSON.parse(/const q = (\{.*\});/.exec(expr)![1]!) as SeenReq;
      seen.push(q);
      const a = answer(q);
      return { result: { value: { ok: true, status: a.status, type: "application/json", url: q.url, redirected: false, truncated: false, text: a.body } } };
    },
  };
}

/** The fixture app's answers: search works; the gate call now answers with another shape. */
function fixtureAnswer(req: SeenReq): { status: number; body: string } {
  if (req.url.includes("/api/flights/search")) return { status: 200, body: JSON.stringify(search("x")) };
  if (req.url.includes("/api/gate")) return { status: 200, body: JSON.stringify({ moved: true }) };
  return { status: 404, body: "" };
}

function ports(over: Partial<LearnOpsPorts> = {}, log: { audit: Array<[string, Record<string, unknown>]>; proposed: Array<{ name: string; files: { path: string; content: string }[] }> } = { audit: [], proposed: [] }) {
  const p: LearnOpsPorts = {
    page: () => fakePage(fixtureAnswer),
    propose: async (c) => {
      log.proposed.push({ name: c.name, files: c.files });
      return { ok: true, message: "It goes through the usual change check first.", proposal_id: "pr-1", via: "change_proposal" };
    },
    audit: (kind, payload) => void log.audit.push([kind, payload]),
    ...over,
  };
  return { p, log };
}
const svc = (p: LearnOpsPorts) => new LearnOpsService({ ports: p, sleep: async () => {}, newId: () => "rv1", now: () => 1_700_000_100_000 });

test("verify: each op is replayed once with its example arguments; pass and fail are told in plain words", async () => {
  const seen: SeenReq[] = [];
  const { p, log } = ports({ page: () => fakePage(fixtureAnswer, seen) });
  const r = await svc(p).begin(stopped());
  assert.equal(r.ops.length, 2);
  const s = r.ops.find((o) => /Search/.test(o.title))!;
  const g = r.ops.find((o) => /gate/.test(o.title))!;
  assert.equal(s.verify.state, "works");
  assert.equal(g.verify.state, "failed");
  assert.match(g.verify.detail, /different shape/);
  assert.equal(seen.length, 2, "ONE replay each");
  const q = seen.find((x) => x.url.includes("search"))!;
  assert.equal(new URL(q.url).searchParams.get("q"), "dl", "the example value of the slot (the last one the owner used)");
  assert.equal(q.method, "GET");
  assert.deepEqual(r.seen_not_saved, [{ label: "POST /api/orders", count: 1 }]);
  assert.deepEqual(log.audit.map((a) => a[0]), ["op_proposed", "op_proposed", "op_verified", "op_verified"]);
  const ver = log.audit.filter((a) => a[0] === "op_verified").map((a) => a[1]["result"]);
  assert.deepEqual(ver.sort(), ["failed", "works"]);
  assert.equal(JSON.stringify(log.audit).includes("ua123"), false, "no typed value in the ledger rows");
});

test("review card text is plain: counts and words, no address, id, code or file path", async () => {
  const r = await svc(ports().p).begin(stopped());
  const t = reviewText(r);
  assert.match(t, /^I found 2 things I can look up in Flight board/);
  assert.match(t, /1 worked when I tried it, 1 did not\./);
  assert.match(t, /I also saw 1 action that change something; I did not save those\./);
  assert.match(t, /Keep or Drop each one, then press Save\.$/);
  assert.equal(/\/api|E_[A-Z]|la-1|rv1|https?:|sha256|\.json/.test(t), false, t);
  assert.ok(PLAIN_REPLY.includes("Leave out ids, file paths and error codes"));
});

test("Keep / Drop / Rename: a failed op cannot be kept; rename gives a plain slug; nothing is saved until Save", async () => {
  const { p, log } = ports();
  const s = svc(p);
  const r0 = await s.begin(stopped());
  const search_ = r0.ops.find((o) => /Search/.test(o.title))!;
  const gate = r0.ops.find((o) => /gate/.test(o.title))!;
  assert.throws(() => s.decide("rv1", gate.id, { action: "keep" }), /did not work/);
  s.decide("rv1", gate.id, { action: "drop" });
  const r1 = s.decide("rv1", search_.id, { action: "rename", name: "Look up a flight (flight name)" });
  const renamed = r1.ops.find((o) => o.title === "Look up a flight (flight name)")!;
  assert.equal(renamed.id, "look-up-a-flight");
  assert.equal(renamed.choice, null);
  assert.throws(() => s.decide("rv1", renamed.id, { action: "rename", name: "  " }), /new name/);
  s.decide("rv1", renamed.id, { action: "keep" });
  assert.equal(log.proposed.length, 0, "nothing saved yet");
  assert.equal(s.review("rv1").ops.map((o) => o.choice).join(), "keep,drop");
});

test("save: the kept op becomes ops/<op>.json in a NEW version of app-driver-<slug>, with the Watch-me steps, through the T1 path", async () => {
  const { p, log } = ports();
  const s = svc(p);
  const r0 = await s.begin(stopped());
  const sid = r0.ops.find((o) => /Search/.test(o.title))!.id;
  await assert.rejects(s.save("rv1"), /at least one/);
  s.decide("rv1", sid, { action: "keep" });
  const saved = await s.save("rv1");
  assert.equal(saved.state, "saved");
  assert.equal(saved.saved?.kept, 1);
  assert.match(reviewText(saved), /^Saved 1 thing for Flight board\./);
  assert.equal(log.proposed.length, 1);
  const c = log.proposed[0]!;
  assert.equal(c.name, "app-driver-flights-example-test");
  assert.deepEqual(c.files.map((f) => f.path).sort(), ["SKILL.md", `ops/${sid}.json`]);
  const md = c.files.find((f) => f.path === "SKILL.md")!.content;
  assert.match(md, /^version: 0\.1\.0$/m);
  assert.match(md, /read_ops: \["search-flights"\]/);
  assert.match(md, /1\. Type "ua123" into "Flight"\n2\. Click button "Search"/, "the R72 steps are in the same skill");
  // write it to a real skill folder and load it back exactly as an agent would
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r753-"));
  try {
    const skillDir = path.join(dir, c.name);
    for (const f of c.files) {
      fs.mkdirSync(path.dirname(path.join(skillDir, f.path)), { recursive: true });
      fs.writeFileSync(path.join(skillDir, f.path), f.content);
    }
    const loaded = loadAppOps(skillDir, { isOwnOrigin: ownOriginCheck([APP.origin]) });
    assert.deepEqual(loaded.problems, []);
    assert.deepEqual(loaded.ops.map((o) => o.name), ["search-flights"]);
    assert.equal(loaded.ops[0]!.readOnly, true);
    assert.equal(loaded.ops[0]!.untrusted, true);
    const parsed = parseSkillText(md);
    assert.equal(parsed.ok !== false, true);
    void parseDriverSkill;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(log.audit.filter((a) => a[0] === "op_saved").map((a) => [a[1]["op"], a[1]["skill"], a[1]["version"], a[1]["via"]]), [["search-flights", "app-driver-flights-example-test", "0.1.0", "change_proposal"]]);
  assert.equal((await s.save("rv1")).state, "saved", "saving twice is the same answer, not a second proposal");
  assert.equal(log.proposed.length, 1);
});

test("save onto an existing skill: version goes up one, ops already there stay", async () => {
  const log = { audit: [] as Array<[string, Record<string, unknown>]>, proposed: [] as Array<{ name: string; files: { path: string; content: string }[] }> };
  const old = synthesizeOps({ app: APP, session_id: "old", calls: [call("/api/gate", { flightNumber: "UA1" }, { gate: "A1" })] }).candidates[0]!;
  const existing = {
    files: [
      { path: "SKILL.md", content: '---\nname: app-driver-flights-example-test\ndescription: Flight board driver\nversion: 0.1.4\napp_origins:\n  - https://flights.example.test\napp_kind: web\nread_ops: ["' + old.id + '"]\n---\n\n# x\n\n## Steps\n\n1. Open the board.\n' },
      { path: `ops/${old.id}.json`, content: JSON.stringify(old.op) },
    ],
  };
  const { p } = ports({ existing: async () => existing }, log);
  const s = svc(p);
  const r0 = await s.begin(stopped({ steps: [] }));
  const sid = r0.ops.find((o) => /Search/.test(o.title))!.id;
  s.decide("rv1", sid, { action: "keep" });
  await s.save("rv1");
  const c = log.proposed[0]!;
  const md = c.files.find((f) => f.path === "SKILL.md")!.content;
  assert.match(md, /^version: 0\.1\.5$/m);
  assert.match(md, /^description: Flight board driver$/m);
  assert.match(md, /1\. Open the board\./, "no new Watch-me steps: the old steps stay");
  assert.deepEqual(c.files.map((f) => f.path).sort(), ["SKILL.md", `ops/${old.id}.json`, `ops/${sid}.json`].sort());
  assert.equal(bumpPatch("0.1.4"), "0.1.5");
  assert.equal(bumpPatch(null), "0.1.0");
});

test("the app is closed: nothing can be tried, the card says so and the ops can still be kept; a refused proposal is reported", async () => {
  const { p } = ports({ page: () => null, propose: async () => ({ ok: false, message: "the change check said no", via: "change_proposal" }) });
  const s = svc(p);
  const r = await s.begin(stopped({ reason: "pane_closed" }));
  assert.ok(r.ops.every((o) => o.verify.state === "unchecked" && /not open any more/.test(o.verify.detail)));
  assert.match(reviewText(r), /2 could not be tried/);
  s.decide("rv1", r.ops[0]!.id, { action: "keep" });
  await assert.rejects(s.save("rv1"), /could not save it: the change check said no/);
  assert.equal(s.review("rv1").state, "open", "still open: the owner can try again");
  assert.equal(s.close("rv1").state, "closed");
  assert.match(reviewText(s.review("rv1")), /^Nothing was saved for Flight board/);
});

test("an empty capture opens a closed card that says nothing was found", async () => {
  const s = svc(ports().p);
  const r = await s.begin(stopped({ calls: [call("/api/orders", {}, {}, { method: "POST", write: true })] }));
  assert.equal(r.state, "closed");
  assert.match(reviewText(r), /did not find anything/);
  assert.deepEqual(r.seen_not_saved.length, 1);
});

test("verify details: one replay of the real op call per op, pacing between checks, a 429 leaves the rest unchecked, outcomes in plain words", async () => {
  const calls = [call("/api/flights/UA1/gate", {}, { gate: "A" }), call("/api/flights/DL2/gate", {}, { gate: "B" }), call("/api/airports", {}, { items: [{ c: 1 }] }), call("/api/other", {}, { items: [{ c: 1 }] })];
  const cands = synthesizeOps({ app: APP, session_id: "s", calls }).candidates;
  assert.equal(cands.length, 3);
  const gate = cands.find((c) => /gate/.test(c.title))!;
  assert.deepEqual(exampleArgs(gate.op as never), { flight: "DL2" });
  assert.deepEqual((gate.op as { checks: unknown[] }).checks, [{ status: 200 }, { path: "$.gate", exists: true }], "R75-4's check shapes");
  assert.deepEqual((gate.op as { response: { extract: unknown } }).response.extract, { gate: "$.gate" }, "R75-4's JSONPath");

  const waits: number[] = [];
  let t = 0;
  let k = 0;
  const seen: SeenReq[] = [];
  const page = fakePage(() => (++k === 2 ? { status: 429, body: "slow down" } : { status: 200, body: JSON.stringify({ gate: "A", items: [{ c: 1 }] }) }), seen);
  const out = await verifyAll(cands.map((c) => ({ id: c.id, op: c.op as never })), APP.origin, page, { sleep: async (ms) => void waits.push(ms), random: () => 0.5, now: () => (t += 10) });
  assert.equal(seen.length, 2, "the third op was never tried after the 429");
  assert.equal(waits.length, 1, "one wait before the second call to the same host");
  assert.ok(waits[0]! >= 900 && waits[0]! <= 1000, `about a second: ${waits[0]}`);
  assert.deepEqual([...out.values()].map((v) => v.state), ["works", "unchecked", "unchecked"]);
  assert.match([...out.values()][1]!.detail, /slow down/);
  assert.equal(seen[0]!.url, "https://flights.example.test/api/flights/DL2/gate", "the slot is filled with its example, encoded");

  // plain outcomes for the other answers
  const ok = (data: unknown) => outcomeOf({ ok: true, tier: "API", via: "pane", data, status: 200, host: "h", ms: 5, bytes: 1 });
  const bad = (code: string, status?: number) => outcomeOf({ ok: false, tier: "API", code: code as never, message: "m", ...(status ? { status } : {}), ms: 1 });
  assert.deepEqual([ok({ a: 1, b: 2 }).state, ok({ a: 1, b: 2 }).detail], ["works", "answered with a, b"]);
  assert.match(bad("op_http_error", 500).detail, /answered 500/);
  assert.equal(bad("op_check_failed").state, "failed");
  assert.equal(bad("login_expired").state, "unchecked");
  assert.equal(bad("op_wrong_page").state, "unchecked");
  for (const code of ["op_http_error", "op_check_failed", "login_expired", "rate_limited", "op_not_json"]) assert.equal(/op_|E_|https?:/.test(bad(code, 500).detail), false, "no code or address in the words");
});

test("the check runs inside the page over the pane's own CDP session: Runtime.evaluate with the page's own login, a page that moved is not asked", async () => {
  const cands = synthesizeOps({ app: APP, session_id: "s", calls: [call("/api/airports", {}, { items: [{ c: 1 }] })] }).candidates;
  const methods: string[] = [];
  const seen: SeenReq[] = [];
  const page = fakePage(() => ({ status: 200, body: JSON.stringify({ items: [{ c: 1 }] }) }), seen, methods);
  const sent: Array<Record<string, unknown>> = [];
  const spy: PageSession = { send: async (m, p) => (sent.push({ m, ...p }), page.send(m, p)) };
  const out = await verifyAll([{ id: cands[0]!.id, op: cands[0]!.op as never }], APP.origin, spy, { sleep: async () => {} });
  assert.equal(out.get(cands[0]!.id)!.state, "works");
  assert.deepEqual(methods, ["Runtime.evaluate"]);
  assert.match(String(sent[0]!["expression"]), /credentials: "include"/);
  assert.equal(sent[0]!["awaitPromise"], true);
  assert.equal(seen[0]!.headers["cookie"] ?? seen[0]!.headers["Cookie"], undefined, "no cookie value is ever put in the request by Trellis");
  // an op of another address than the pane's own page is not asked
  const foreign = { ...(cands[0]!.op as object), request: { method: "GET", url: "https://evil.example.test/x" } };
  const none = await verifyAll([{ id: "f", op: foreign as never }], APP.origin, spy, { sleep: async () => {} });
  assert.equal(none.get("f")!.state, "unchecked");
  assert.equal(sent.length, 1, "nothing was sent for another address");
});

test("save with approvedOrigins merges new ops into existing app-driver-* while keeping existing ops, old steps, old description, and bumping version", async () => {
  const FEED_ORIGIN = "https://feed.example.test";
  const log = { audit: [] as Array<[string, Record<string, unknown>]>, proposed: [] as Array<{ name: string; files: { path: string; content: string }[] }> };
  const old = synthesizeOps({ app: APP, session_id: "old", calls: [call("/api/gate", { flightNumber: "UA1" }, { gate: "A1" })] }).candidates[0]!;
  const existing = {
    files: [
      {
        path: "SKILL.md",
        content:
          "---\n" +
          "name: app-driver-flights-example-test\n" +
          "description: Flight board driver\n" +
          "version: 0.1.4\n" +
          "app_origins:\n" +
          "  - https://flights.example.test\n" +
          "app_kind: web\n" +
          `read_ops: ["${old.id}"]\n` +
          "---\n\n# x\n\n## Steps\n\n1. Open the board.\n",
      },
      { path: `ops/${old.id}.json`, content: JSON.stringify(old.op) },
    ],
  };
  const feedCall: SynthCall = {
    n: ++n,
    t: 1_700_000_000_000 + n * 1000,
    method: "GET",
    url: `${FEED_ORIGIN}/quakes.json`,
    host: "feed.example.test",
    path: "/quakes.json",
    write: false,
    status: 200,
    request: {},
    response: { body: JSON.stringify({ items: [{ id: "q1" }] }) },
  };
  const egressFetch = async (url: string) => {
    if (url.startsWith(FEED_ORIGIN)) return { status: 200, headers: { get: () => "application/json" }, text: async () => JSON.stringify({ items: [{ id: "q1" }] }) };
    return { status: 404, headers: { get: () => "text/plain" }, text: async () => "" };
  };
  const { p } = ports({ existing: async () => existing }, log);
  const s = new LearnOpsService({ ports: p, sleep: async () => {}, newId: () => "rv-feed", now: () => 1_700_000_100_000, egressFetch: egressFetch as never });
  const r0 = await s.begin(stopped({ calls: [feedCall], steps: [{ index: 1, kind: "click", at: 1000, words: "Click About" }], approvedOrigins: [FEED_ORIGIN] }));
  assert.equal(r0.ops.length, 1);
  assert.equal(r0.ops[0]!.verify.state, "works");
  s.decide("rv-feed", r0.ops[0]!.id, { action: "keep" });
  await s.save("rv-feed");
  assert.equal(log.proposed.length, 1);
  const c = log.proposed[0]!;
  const md = c.files.find((f) => f.path === "SKILL.md")!.content;
  assert.match(md, /^version: 0\.1\.5$/m);
  assert.match(md, /^description: Flight board driver$/m);
  assert.match(md, /1\. Open the board\./);
  assert.doesNotMatch(md, /Click About/);
  assert.match(md, /https:\/\/flights\.example\.test/);
  assert.match(md, /https:\/\/feed\.example\.test/);
  assert.deepEqual(c.files.map((f) => f.path).sort(), ["SKILL.md", `ops/${old.id}.json`, `ops/${r0.ops[0]!.id}.json`].sort());
});

test("bindLearnOps with explore: true and approvedOrigins auto-keeps works ops and calls propose via the normal save path", async () => {
  const FEED_ORIGIN = "https://feed.example.test";
  let synth: ApiSynthesizer | null = null;
  const proposed: Array<{ name: string; files: { path: string; content: string }[] }> = [];
  const wiring = bindLearnOps({
    api: { setSynthesizer: (fn) => { synth = fn; } },
    page: () => fakePage(fixtureAnswer),
    propose: async (c) => {
      proposed.push({ name: c.name, files: c.files });
      return { ok: true, message: "Proposed.", proposal_id: "pr-explore", via: "change_proposal" };
    },
    append: async () => {},
    sleep: async () => {},
    egressFetch: (async (url: string) => {
      if (url.startsWith(FEED_ORIGIN)) return { status: 200, headers: { get: () => "application/json" }, text: async () => JSON.stringify({ items: [{ id: "q1" }] }) };
      return { status: 404, headers: { get: () => "text/plain" }, text: async () => "" };
    }) as never,
  });
  try {
    assert.ok(synth);
    const feedCall: SynthCall = {
      n: ++n,
      t: 1_700_000_000_000 + n * 1000,
      method: "GET",
      url: `${FEED_ORIGIN}/quakes.json`,
      host: "feed.example.test",
      path: "/quakes.json",
      write: false,
      status: 200,
      request: {},
      response: { body: JSON.stringify({ items: [{ id: "q1" }] }) },
    };
    const out = await synth!({
      session: { id: "la-exp", pane_id: "p1", app: APP, agent_id: "coder", started_at: new Date().toISOString(), status: "stopped", counts: { seen: 1, kept: 1, writes: 0 } } as never,
      reason: "kheira",
      calls: [feedCall as never],
      steps: [],
      capture: null,
      explore: true,
      approvedOrigins: [FEED_ORIGIN],
    });
    assert.equal(out.opsTotal, 1);
    assert.equal(out.kept?.length, 1);
    assert.equal(out.savedMessage, "Proposed.");
    assert.equal(out.saveFailed, undefined);
    assert.equal(proposed.length, 1);
    const md = proposed[0]!.files.find((f) => f.path === "SKILL.md")!.content;
    assert.match(md, /https:\/\/feed\.example\.test/);
  } finally {
    wiring.close();
  }
});

test("bindLearnOps with explore: true when propose fails returns kept: [] and saveFailed: true", async () => {
  const FEED_ORIGIN = "https://feed.example.test";
  let synth: ApiSynthesizer | null = null;
  const wiring = bindLearnOps({
    api: { setSynthesizer: (fn) => { synth = fn; } },
    page: () => fakePage(fixtureAnswer),
    propose: async () => ({ ok: false, message: "denied", via: "change_proposal" }),
    append: async () => {},
    sleep: async () => {},
    egressFetch: (async (url: string) => {
      if (url.startsWith(FEED_ORIGIN)) return { status: 200, headers: { get: () => "application/json" }, text: async () => JSON.stringify({ items: [{ id: "q1" }] }) };
      return { status: 404, headers: { get: () => "text/plain" }, text: async () => "" };
    }) as never,
  });
  try {
    assert.ok(synth);
    const feedCall: SynthCall = {
      n: ++n,
      t: 1_700_000_000_000 + n * 1000,
      method: "GET",
      url: `${FEED_ORIGIN}/quakes.json`,
      host: "feed.example.test",
      path: "/quakes.json",
      write: false,
      status: 200,
      request: {},
      response: { body: JSON.stringify({ items: [{ id: "q1" }] }) },
    };
    const out = await synth!({
      session: { id: "la-exp-fail", pane_id: "p1", app: APP, agent_id: "coder", started_at: new Date().toISOString(), status: "stopped", counts: { seen: 1, kept: 1, writes: 0 } } as never,
      reason: "kheira",
      calls: [feedCall as never],
      steps: [],
      capture: null,
      explore: true,
      approvedOrigins: [FEED_ORIGIN],
    });
    assert.equal(out.opsTotal, 1);
    assert.deepEqual(out.kept, []);
    assert.equal(out.saveFailed, true);
    assert.equal(out.savedMessage, undefined);
  } finally {
    wiring.close();
  }
});
