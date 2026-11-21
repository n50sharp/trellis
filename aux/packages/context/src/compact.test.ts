import { test } from "node:test";
import assert from "node:assert/strict";
import { extractConstraints, extractIdentifiers } from "./capsule.ts";
import { EPOCH_IDLE_MS, SESSION_IDLE_MS, chooseCut, compact, decide } from "./compact.ts";
import { FAKE_SECRET, PREFIX, Seq, assistantEv, ids, recorder, redact, toolEv, turn, userEv } from "./fixtures.ts";
import { FALLBACK_GOAL, NO_RESUME_SENTENCE, compactionFrame, skillReloadMarker } from "./prompts.ts";
import { serializePrefix, ContextCompiler } from "./view.ts";

test("decide(): trigger table T1-T4", () => {
  const B = 100_000;
  const rows: Array<[number, number, boolean, string | null, string, boolean]> = [
    [10_000, 0, false, null, "none", false],
    [60_000, 0, false, null, "none", false],
    [60_001, 0, false, "T1", "retain", false],
    [100_000, 0, false, "T1", "retain", false],
    [100_001, 0, false, "T2", "compact", false],
    [100_001, EPOCH_IDLE_MS, false, "T2", "compact", true],
    [140_000, 0, false, "T2", "compact", false],
    [140_001, 0, false, "T3", "compact", true],
    [140_001, SESSION_IDLE_MS, true, "T3", "compact", true],
    [5_000, SESSION_IDLE_MS, false, "T4", "session_capsule", true],
    [5_000, 0, true, "T4", "session_capsule", true],
    [120_000, 0, true, "T4", "session_capsule", true],
  ];
  for (const [live, idle, ended, trigger, action, immediate] of rows) {
    assert.deepEqual(decide(live, B, idle, ended), { trigger, action, immediate }, `row ${live} ${idle} ${ended}`);
  }
});

test("constraint quoting: user rule sentences verbatim, deduplicated, in order", () => {
  const got = extractConstraints([
    "Please refactor the parser. You must keep the public API stable. Thanks!",
    "Never push to main.\nAlways run the tests first.",
    "Do not touch docs/spec/. You must keep the public API stable.",
    "what about lunch?",
  ]);
  assert.deepEqual(got, [
    "You must keep the public API stable.",
    "Never push to main.",
    "Always run the tests first.",
    "Do not touch docs/spec/.",
  ]);
});

test("identifier index: paths, ids, hashes, URLs and numbers by regex", () => {
  const got = extractIdentifiers([
    "See https://example.test/build/77?x=1 and core/ledger/append.go, commit 9ba85b1, error E_POLICY_FORBID.",
    "Port 8443, version 1.5.2, request 0190a8c4-1b2c-7d3e-8f40-123456789abc, card T031, path C:\\Trellis\\data.",
  ]);
  for (const want of [
    "https://example.test/build/77?x=1",
    "core/ledger/append.go",
    "9ba85b1",
    "E_POLICY_FORBID",
    "8443",
    "1.5.2",
    "0190a8c4-1b2c-7d3e-8f40-123456789abc",
    "T031",
    "C:\\Trellis\\data",
  ]) {
    assert.ok(got.includes(want), `missing ${want} in ${JSON.stringify(got)}`);
  }
  assert.ok(!got.includes("77"), "fragments of a listed identifier are skipped");
});

async function session(c: ContextCompiler, turns: number) {
  const st = c.createState({ session_id: "sess-1", prefix: PREFIX });
  const seq = new Seq();
  await c.ingest(st, userEv(seq, "turn-0", `Goal: ship v1.5.2. You must never print ${FAKE_SECRET}. Do not touch docs/spec/.`));
  await c.ingest(st, assistantEv(seq, "turn-0", `Noted, key ${FAKE_SECRET} stays hidden.`, { id: "call-0", name: "shell" }));
  await c.ingest(st, toolEv(seq, "turn-0", "call-0", "shell", `env: TOKEN=${FAKE_SECRET}\nsee https://ci.example.test/run/31`));
  for (let i = 1; i <= turns; i++) await turn(c, st, seq, i, `step ${i}: edit src/mod${i}.ts and keep notes ${"word ".repeat(50)}`, `contents of mod${i}\n${"x".repeat(400)}`);
  return { st, seq };
}

test("compaction: prune first, both events with correct covers, capsule sections, frame, new epoch", async () => {
  const c = new ContextCompiler({ budget: 2_000, tail_floor: 400 });
  const { st } = await session(c, 12);
  const firstId = st.items[0].event_id;
  const hash0 = c.prefixHash(st);
  const r = recorder();
  let epochAtAppend = -1;
  const append = async (evs: Parameters<typeof r.append>[0]) => {
    epochAtAppend = st.epoch;
    await r.append(evs);
  };
  const res = await compact(st, { summarize: r.summarize, append, redact, trigger: "T2", newId: () => "cap-A" });
  assert.equal(res.status, "compacted");
  assert.equal(epochAtAppend, 0, "ledger append happens before the view switch");
  assert.equal(st.epoch, 1);
  assert.ok(res.reclaimed > 0, "deterministic prune ran");
  assert.equal(r.prompts.length, 1);
  assert.ok(!r.prompts[0].includes("x".repeat(400)), "old tool output reached the summary only as one line");

  assert.equal(r.appended.length, 1);
  const [comp, created] = r.appended[0];
  assert.equal(comp.kind, "compaction");
  assert.equal(created.kind, "capsule_created");
  const cp = comp.payload as Record<string, unknown>;
  const covers = cp.covers as string[];
  assert.equal(covers[0], firstId);
  const lastCovered = covers[1];
  assert.ok(!st.items.some((i) => i.event_id <= lastCovered), "tail starts after the covered range");
  assert.equal(st.items[0].kind, "user_msg", "cut on a turn boundary");
  assert.deepEqual(Object.keys(cp).sort(), ["capsule_id", "coverage_ok", "covers", "tokens_after", "tokens_before", "trigger"]);
  assert.equal(cp.capsule_id, "cap-A");
  assert.equal(cp.trigger, "T2");
  assert.equal(cp.coverage_ok, true);
  assert.ok((cp.tokens_after as number) < (cp.tokens_before as number));
  assert.equal(cp.tokens_after, c.liveTokens(st));
  const cc = created.payload as Record<string, unknown>;
  assert.deepEqual(Object.keys(cc).sort(), ["capsule_id", "covers", "fields", "level", "model", "prompt_version"]);
  assert.equal(cc.level, "segment");
  assert.deepEqual(cc.covers, covers);
  assert.equal(cc.model, "lane-compaction-model");
  assert.equal(cc.prompt_version, "segment/1");

  const cap = res.capsule;
  assert.ok(cap);
  const t = cap.text;
  const order = ["## Goal", "## Constraints", "## Decisions", "## Identifiers index", "## Open items", "## Next actions"];
  let pos = -1;
  for (const h of order) {
    const p = t.indexOf(h);
    assert.ok(p > pos, `${h} in order`);
    pos = p;
  }
  assert.ok(t.includes("Ship the release.") && t.includes("Use pnpm.") && t.includes("- Rerun CI"));
  assert.ok(t.includes("> You must never print [REDACTED]."));
  assert.ok(t.includes("> Do not touch docs/spec/."));
  assert.ok(t.includes("- https://ci.example.test/run/31"));
  assert.ok(t.includes("- src/mod1.ts"));
  assert.ok(t.trimEnd().endsWith("history_expand cap-A for the raw events."));
  assert.ok(t.includes("history_search"));
  assert.ok(!t.includes(NO_RESUME_SENTENCE), "segment capsules have no handover sentence");

  // The new prefix: capsule message with its id, then the frame.
  assert.notEqual(c.prefixHash(st), hash0);
  const pre = c.prefixMessages(st);
  const capMsg = JSON.stringify(pre[1]);
  assert.ok(capMsg.includes(`<capsule id=\\"cap-A\\" level=\\"segment\\" covers=\\"${covers[0]}..${covers[1]}\\">`));
  const frame = (pre[2] as { content: Array<{ text: string }> }).content[0].text;
  assert.equal(frame, compactionFrame("cap-A", []));
  assert.match(frame, /compacted into capsule cap-A/);
  assert.match(frame, /tools remain active/);
  assert.match(frame, /latest user message wins/);
});

test("compaction: deterministic fallback capsule when summarize throws", async () => {
  const c = new ContextCompiler({ budget: 2_000, tail_floor: 400 });
  const { st } = await session(c, 12);
  const r = recorder();
  const res = await compact(st, {
    summarize: async () => {
      throw new Error("lane down");
    },
    append: r.append,
    redact,
    trigger: "T3",
    newId: () => "cap-F",
  });
  assert.equal(res.status, "compacted");
  assert.equal(res.fallback, true);
  assert.equal(res.error, "lane down");
  const t = res.capsule!.text;
  assert.ok(t.includes(FALLBACK_GOAL));
  assert.ok(t.includes("> Do not touch docs/spec/."));
  assert.ok(t.includes("- https://ci.example.test/run/31"));
  assert.ok(t.includes("## Last user message"));
  const lastUser = st.items[0].event_id; // tail starts with a user message; the last covered one is earlier
  assert.ok(lastUser);
  assert.match(t, /## Last user message\n> step \d+: edit src\/mod\d+\.ts/);
  const created = r.appended[0][1].payload as Record<string, unknown>;
  assert.equal(created.model, "fallback");
  assert.equal(created.prompt_version, "fallback/1");
  assert.equal((r.appended[0][0].payload as Record<string, unknown>).coverage_ok, true);
});

test("compaction: fallback when summarize times out (signal aborted)", async () => {
  const c = new ContextCompiler({ budget: 2_000, tail_floor: 400 });
  const { st } = await session(c, 12);
  const r = recorder();
  let aborted = false;
  const res = await compact(st, {
    summarize: (_p, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted"));
        });
      }),
    append: r.append,
    redact,
    timeoutMs: 50,
    newId: () => "cap-T",
  });
  assert.equal(res.fallback, true);
  assert.match(res.error ?? "", /timed out/);
  assert.ok(aborted);
});

test("E19-S04: redact runs on all compaction input; the fake secret is in no prompt, capsule or event", async () => {
  const c = new ContextCompiler({ budget: 2_000, tail_floor: 400 });
  const { st, seq } = await session(c, 12);
  const r = recorder(`## Goal\nKeep going.\n## Decisions\nnone\n## Open items\n-\n## Next actions\n- next`);
  const calls: string[] = [];
  const spy = (t: string) => {
    calls.push(t);
    return redact(t);
  };
  await compact(st, { ...r, redact: spy, force: true, newId: ids() });
  // Second compaction: the previous capsule feeds the next prompt.
  for (let i = 20; i <= 32; i++) await turn(c, st, seq, i, `more ${i}, the key is ${FAKE_SECRET}`);
  await compact(st, { ...r, redact: spy, force: true, newId: ids() });
  assert.equal(r.prompts.length, 2);
  assert.ok(calls.some((t) => t.includes(FAKE_SECRET)), "the redactor saw the raw secret");
  for (const p of r.prompts) assert.ok(!p.includes(FAKE_SECRET), "secret in a summarize prompt");
  assert.ok(r.prompts[1].includes("<previous-capsule"));
  assert.ok(!JSON.stringify(r.appended).includes(FAKE_SECRET), "secret in an appended event");
  for (const cap of st.capsules) assert.ok(!cap.text.includes(FAKE_SECRET));
  assert.ok(!serializePrefix(c.prefixMessages(st)).includes(FAKE_SECRET), "secret in the prefix");
});

test("constraints carry forward across compactions and stay verbatim", async () => {
  const c = new ContextCompiler({ budget: 2_000, tail_floor: 400 });
  const { st, seq } = await session(c, 12);
  const r = recorder();
  await compact(st, { ...r, redact, force: true, newId: ids() });
  for (let i = 20; i <= 32; i++) await turn(c, st, seq, i, `more ${i}`);
  const res = await compact(st, { ...r, redact, force: true, newId: ids() });
  assert.ok(res.capsule!.text.includes("> Do not touch docs/spec/."));
  assert.equal(res.capsule!.children.length, 1, "iterative: child is the previous segment capsule");
});

test("E02-S02: a skill loaded in the compacted span leaves a reload marker in the frame", async () => {
  const c = new ContextCompiler({ budget: 2_000, tail_floor: 400 });
  const st = c.createState({ session_id: "s", prefix: PREFIX });
  const seq = new Seq();
  await c.ingest(st, userEv(seq, "t0", "use the deploy skill"));
  await c.ingest(st, assistantEv(seq, "t0", "loading", { id: "sv", name: "skill_view", args: { name: "deploy" } }));
  await c.ingest(st, toolEv(seq, "t0", "sv", "skill_view", "# deploy\nSteps: build, sign, ship."));
  for (let i = 1; i <= 12; i++) await turn(c, st, seq, i, `step ${i}`, "y".repeat(300));
  const r = recorder();
  const res = await compact(st, { ...r, redact, force: true, newId: () => "cap-S" });
  assert.ok(st.frame?.includes(skillReloadMarker("deploy")));
  assert.equal(skillReloadMarker("deploy"), "[skill deploy was loaded; call skill_view to reload]");
  assert.equal(res.status, "compacted");
});

test("append failure leaves the view unchanged", async () => {
  const c = new ContextCompiler({ budget: 2_000, tail_floor: 400 });
  const { st } = await session(c, 12);
  const r = recorder();
  const hash = c.prefixHash(st);
  const n = st.items.length;
  await assert.rejects(
    compact(st, {
      summarize: r.summarize,
      append: async () => {
        throw new Error("E_UNAVAILABLE");
      },
      redact,
      force: true,
    }),
    /E_UNAVAILABLE/,
  );
  assert.equal(st.epoch, 0);
  assert.equal(st.items.length, n);
  assert.equal(c.prefixHash(st), hash);
});

test("skipped when everything is inside the tail; pruned when prune alone is enough", async () => {
  const c = new ContextCompiler({ budget: 100_000, tail_floor: 50_000 });
  const { st } = await session(c, 3);
  const r = recorder();
  const s1 = await compact(st, { ...r, redact });
  assert.equal(s1.status, "skipped");
  const c2 = new ContextCompiler({ budget: 100_000, tail_floor: 100 });
  const { st: st2 } = await session(c2, 6);
  const s2 = await compact(st2, { ...r, redact });
  assert.equal(s2.status, "pruned");
  assert.equal(r.prompts.length, 0, "no model call");
  assert.equal(r.appended.length, 0);
});

test("chooseCut never splits a tool call from its result", async () => {
  const c = new ContextCompiler({ budget: 100_000 });
  const st = c.createState({ session_id: "s", prefix: PREFIX });
  const seq = new Seq();
  await c.ingest(st, userEv(seq, "t", "one long turn"));
  for (let i = 0; i < 6; i++) {
    await c.ingest(st, assistantEv(seq, "t", `call ${i}`, { id: `k${i}`, name: "shell" }));
    await c.ingest(st, toolEv(seq, "t", `k${i}`, "shell", "z".repeat(200)));
  }
  const cut = chooseCut(st.items, 100);
  assert.ok(cut > 0);
  assert.equal(st.items[cut].kind, "assistant_msg");
});
