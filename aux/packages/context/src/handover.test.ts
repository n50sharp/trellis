import { test } from "node:test";
import assert from "node:assert/strict";
import { renderCapsuleText } from "./capsule.ts";
import { FAKE_SECRET, PREFIX, recorder, redact } from "./fixtures.ts";
import { handover, startView } from "./handover.ts";
import { NO_RESUME_SENTENCE } from "./prompts.ts";
import { estimateTokens } from "./tokens.ts";
import type { Capsule, CapsuleLevel } from "./types.ts";
import { ContextCompiler, serializePrefix } from "./view.ts";

function cap(id: string, level: CapsuleLevel, covers: [string, string], extra: Partial<Capsule["sections"]> = {}, children: string[] = []): Capsule {
  const sections = {
    goal: `goal of ${id}`,
    constraints: [`Never deploy on Friday (${id}).`],
    decisions: `decided in ${id}`,
    identifiers: [`src/${id}.ts`],
    open_items: `open in ${id}`,
    next_actions: `- next for ${id}`,
    ...extra,
  };
  return { capsule_id: id, level, covers, children, session_id: "s1", sections, text: renderCapsuleText(id, level, sections), model: "m", prompt_version: "segment/1", fallback: false };
}

const ANSWER = "## Goal\nShip v2.\n## Decisions\nUse blue/green.\nResume the deploy now.\n## Open items\n- flaky test\n## Next actions\n- rerun CI\n- tag v2";

test("session capsule from the session's segment capsules: children, covers, capsule_created", async () => {
  const segs = [cap("seg-1", "segment", ["ev-001", "ev-050"]), cap("seg-2", "segment", ["ev-051", "ev-120"])];
  const r = recorder(ANSWER);
  const res = await handover("session", { capsules: segs, summarize: r.summarize, append: r.append, redact, newId: () => "ses-1" });
  assert.ok("capsule" in res);
  assert.equal(res.capsule_id, "ses-1");
  assert.equal(res.capsule.level, "session");
  assert.deepEqual(res.capsule.covers, ["ev-001", "ev-120"]);
  assert.deepEqual(res.capsule.children, ["seg-1", "seg-2"]);
  assert.equal(r.appended.length, 1);
  const [ev] = r.appended[0];
  assert.equal(ev.kind, "capsule_created");
  const p = ev.payload as Record<string, unknown>;
  assert.deepEqual(Object.keys(p).sort(), ["capsule_id", "covers", "fields", "level", "model", "prompt_version"]);
  assert.equal(p.level, "session");
  assert.deepEqual(p.covers, ["ev-001", "ev-120"]);
  assert.deepEqual((p.fields as Record<string, unknown>).children, ["seg-1", "seg-2"]);
  assert.equal(p.prompt_version, "handover/1");
  assert.ok(r.prompts[0].includes('<capsule id="seg-1"') && r.prompts[0].includes('<capsule id="seg-2"'));
});

test("handover text: Next actions section, fixed no-resume sentence, no resume instruction", async () => {
  const segs = [cap("seg-1", "segment", ["ev-001", "ev-050"])];
  const r = recorder(ANSWER);
  const res = await handover("session", { capsules: segs, summarize: r.summarize, append: r.append, newId: () => "ses-9" });
  assert.ok("capsule" in res);
  const t = res.capsule.text;
  assert.ok(t.includes("## Next actions\nIf, and only if, the user asks to continue:\n- rerun CI\n- tag v2"));
  assert.ok(t.includes(NO_RESUME_SENTENCE));
  assert.equal(NO_RESUME_SENTENCE, "Do not resume this work unless the latest user message asks for it.");
  assert.ok(!t.includes("Resume the deploy now."), "model resume instruction stripped");
  assert.ok(t.includes("> Never deploy on Friday (seg-1)."), "constraints carried verbatim");
  assert.ok(t.trimEnd().endsWith("history_expand ses-9 for the raw events."));
});

test("Next actions section is present even when the model leaves it out", async () => {
  const r = recorder("## Goal\nonly a goal");
  const res = await handover("session", { capsules: [cap("seg-1", "segment", ["a", "b"])], summarize: r.summarize, append: r.append });
  assert.ok("capsule" in res);
  assert.match(res.capsule.text, /## Next actions\n\(none recorded\)/);
});

test("day capsule from that day's session capsules; week from the week's day capsules", async () => {
  const r = recorder(ANSWER);
  const ses = [cap("ses-1", "session", ["ev-001", "ev-120"]), cap("ses-2", "session", ["ev-121", "ev-300"])];
  const day = await handover("day", { capsules: [cap("seg-x", "segment", ["ev-001", "ev-010"]), ...ses], summarize: r.summarize, append: r.append, newId: () => "day-1" });
  assert.ok("capsule" in day);
  assert.equal(day.capsule.level, "day");
  assert.deepEqual(day.capsule.children, ["ses-1", "ses-2"], "only session capsules are children of a day");
  assert.deepEqual(day.capsule.covers, ["ev-001", "ev-300"]);
  assert.ok(estimateTokens(day.capsule.text) <= 1_000);
  const days = [day.capsule, cap("day-2", "day", ["ev-301", "ev-900"])];
  const week = await handover("week", { capsules: days, summarize: r.summarize, append: r.append, newId: () => "week-1" });
  assert.ok("capsule" in week);
  assert.equal(week.capsule.level, "week");
  assert.deepEqual(week.capsule.children, ["day-1", "day-2"]);
  assert.ok(estimateTokens(week.capsule.text) <= 600);
  assert.ok(week.capsule.text.includes(NO_RESUME_SENTENCE));
  assert.equal(week.capsule.session_id, null);
  assert.deepEqual(
    r.appended.map((e) => (e[0].payload as { level: string }).level),
    ["day", "week"],
  );
});

test("skipped when nothing is new since the last capsule of that level", async () => {
  const r = recorder(ANSWER);
  const ses = [cap("ses-1", "session", ["ev-001", "ev-120"])];
  const prevDay = cap("day-0", "day", ["ev-001", "ev-120"], {}, ["ses-1"]);
  const res = await handover("day", { capsules: [...ses, prevDay], summarize: r.summarize, append: r.append });
  assert.deepEqual(res, { skipped: "nothing new since the last day capsule" });
  assert.equal(r.prompts.length, 0);
  assert.equal(r.appended.length, 0);
  const none = await handover("week", { capsules: [], summarize: r.summarize, append: r.append });
  assert.ok("skipped" in none);
});

test("handover falls back to a deterministic capsule when summarize fails; redact covers its input", async () => {
  const r = recorder(ANSWER);
  const seg = cap("seg-1", "segment", ["a", "b"], { decisions: `use key ${FAKE_SECRET}` });
  const res = await handover("session", {
    capsules: [seg],
    summarize: async (p) => {
      r.prompts.push(p);
      throw new Error("lane down");
    },
    append: r.append,
    redact,
  });
  assert.ok("capsule" in res);
  assert.equal(res.fallback, true);
  assert.equal(res.capsule.model, "fallback");
  assert.ok(res.capsule.text.includes("summary unavailable, use history_search"));
  assert.ok(res.capsule.text.includes(NO_RESUME_SENTENCE));
  assert.ok(!r.prompts[0].includes(FAKE_SECRET));
});

test("startView: week + day + last session capsule, about 3k tokens, oldest trimmed first", () => {
  const long = (n: number) => "detail ".repeat(n);
  const caps = [
    cap("ses-old", "session", ["a", "b"]),
    cap("week-1", "week", ["a", "z"], { decisions: long(900), open_items: long(400) }),
    cap("day-1", "day", ["m", "z"], { decisions: long(900) }),
    cap("ses-last", "session", ["x", "z"], { decisions: long(300) }),
  ];
  const view = startView(caps);
  assert.deepEqual(view.map((c) => c.capsule_id), ["week-1", "day-1", "ses-last"]);
  const total = view.reduce((n, c) => n + estimateTokens(c.text) + 30, 0);
  assert.ok(total <= 3_100, `total ${total}`);
  const lastOriginal = caps[3];
  assert.equal(view[2].text, lastOriginal.text, "newest capsule untouched while trimming the older ones suffices");
  assert.ok(view[0].text.length < caps[1].text.length, "week (oldest) trimmed");
  for (const c of view) {
    assert.ok(c.text.includes("## Constraints"));
    assert.ok(c.text.includes("## Next actions"));
    assert.ok(c.text.includes(NO_RESUME_SENTENCE));
  }
  // A new session starts from that stack; the retrieval slot stays in the current turn.
  const comp = new ContextCompiler({ budget: 50_000 });
  const st = comp.createState({ session_id: "s2", prefix: PREFIX, capsules: view });
  const msgs = comp.build(st, { turn_id: "t1", text: "hi", retrieval: [{ id: "m1", text: "fact" }] });
  const pre = serializePrefix(comp.prefixMessages(st));
  assert.ok(pre.indexOf('id=\\"week-1\\"') < pre.indexOf('id=\\"day-1\\"'));
  assert.ok(pre.indexOf('id=\\"day-1\\"') < pre.indexOf('id=\\"ses-last\\"'));
  assert.ok(!pre.includes("recalled-context"));
  assert.ok(JSON.stringify(msgs[msgs.length - 1]).includes("recalled-context"));
  assert.deepEqual(startView([]), []);
});
