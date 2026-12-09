// v1.1.0 J1: the JEV served model id carries a patch part ("jev-1.14.0") and sometimes a provider prefix or a
// "-free" tail; the confidence floor is looked up on major.minor (floorFor), so a confident answer is a decision,
// not an "unknown_model" fallback. A major.minor that is not listed still falls back. Fake fetch only, no network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFastDecider, DEFAULT_FAST_SETTINGS, floorFor, type FastSettings } from "./fast.ts";

const ON: FastSettings = { ...DEFAULT_FAST_SETTINGS, mode: "on" };
const OPTS = [
  { id: "open-invoices", description: "Opens the invoice queue" },
  { id: "check-build", description: "Checks the latest build" },
];
const Q = { use: "route" as const, state: { words: "open the invoices please" }, options: OPTS, question: "Which skill fits what the owner asked?" };

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

function mk(reply: () => Response) {
  const events: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const d = createFastDecider({
    fetch: (async () => reply()) as unknown as typeof fetch,
    settings: () => ON,
    append: (kind, payload) => { events.push({ kind, payload }); },
    now: () => new Date(2026, 11, 9, 10, 0, 0).getTime(),
  });
  return { d, events };
}

const confident = (model: string) => () =>
  json({ model, usage: { input_tokens: 200, output_tokens: 3 }, answers: { pick: { type: "choice", choice: "open-invoices", probabilities: { "open-invoices": 0.95, "check-build": 0.03, none: 0.02 }, confidence: 0.97 } } });

test("floorFor matches on major.minor after dropping a provider prefix, a patch part and a -free tail", () => {
  for (const m of ["jev-1.14", "jev-1.14.0", "jev-1.14.7", "typesafe/jev-1.14.0", "~typesafe/jev-1.14.0", "jev-1.13-free", "jev-1.13.0", "jev-1.14.0-free", "jev-latest", "typesafe/jev-latest", "~typesafe/jev-latest"]) {
    assert.equal(floorFor(m), 0.85, m);
  }
  for (const m of ["jev-2.0.0", "jev-1.4", "jev-1.140", "jev-9.9", "other/jev-1.14.0", "notjev-1.14", "jev-1.14.0-pro", "", undefined]) {
    assert.equal(floorFor(m), undefined, String(m));
  }
});

test("a confident answer from served jev-1.14.0 (and its prefixed / -free forms) is a decision, not a fallback", async () => {
  for (const model of ["jev-1.14.0", "typesafe/jev-1.14.0", "jev-1.13-free"]) {
    const { d, events } = mk(confident(model));
    const r = await d.choose(Q);
    assert.ok("pick" in r, `${model}: ${JSON.stringify(r)}`);
    if ("pick" in r) {
      assert.equal(r.pick, "open-invoices");
      assert.equal(r.model, model, "the answer keeps the exact served id");
    }
    assert.equal(events.length, 1);
    assert.equal(events[0]!.payload["outcome"], "acted", model);
    assert.equal(events[0]!.payload["floor"], 0.85, model);
    assert.equal(events[0]!.payload["jev_model"], model, "the audit event keeps the exact served id");
    assert.equal(events[0]!.payload["fallback_reason"], undefined, model);
  }
});

test("a served major.minor that is not listed (jev-2.0.0) still falls back unknown_model, audited with the exact id", async () => {
  const { d, events } = mk(confident("jev-2.0.0"));
  assert.deepEqual(await d.choose(Q), { fallback: "unknown_model" });
  assert.equal(events.length, 1);
  assert.equal(events[0]!.payload["outcome"], "fell_back");
  assert.equal(events[0]!.payload["fallback_reason"], "unknown_model");
  assert.equal(events[0]!.payload["jev_model"], "jev-2.0.0");
});

test("yesno records the major.minor floor for served jev-1.14.0 and keeps the exact id", async () => {
  const { d, events } = mk(() => json({ model: "jev-1.14.0", usage: { input_tokens: 50, output_tokens: 1 }, answers: { yes: { type: "noul", noul: 0.91 } } }));
  const r = await d.yesno({ use: "monitor", state: { status: "page loaded" }, question: "Is the page healthy?" });
  assert.ok("p" in r, JSON.stringify(r));
  if ("p" in r) assert.equal(r.model, "jev-1.14.0");
  assert.equal(events[0]!.payload["floor"], 0.85);
  assert.equal(events[0]!.payload["jev_model"], "jev-1.14.0");
});
