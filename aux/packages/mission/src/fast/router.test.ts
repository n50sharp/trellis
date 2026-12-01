// R76 fast skill router (pure): rungs 0-2, never offering irreversible skills, every doubt means "none".
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRouter, type RouteCandidate, type RouterDeps } from "./router.ts";

const SKILLS: RouteCandidate[] = [
  { id: "learned-cloud", name: "show cloud layer", kind: "skill", description: "Maps: turn on the cloud layer", labels: ["Layers", "Cloud"] },
  { id: "learned-cloud-all", name: "show cloud layer for all regions", kind: "skill", description: "Maps: cloud layer everywhere", labels: ["Layers"] },
  { id: "learned-pay", name: "pay the invoice", kind: "skill", description: "Billing: pay the latest invoice", labels: ["Open invoice", "Pay now"] },
  { id: "learned-orders", name: "open order list", kind: "skill", description: "Shop: open the list of orders", labels: ["Orders"] },
  { id: "op:shop/list_orders", name: "list_orders", kind: "op", description: "Read the open orders of the shop" },
];

const irreversible = (l: string): boolean => /pay|delete|send/i.test(l);

function make(over: Partial<RouterDeps> = {}) {
  const calls = { choose: [] as unknown[], yesno: [] as unknown[] };
  const deps: RouterDeps = {
    candidates: () => SKILLS,
    irreversible,
    choose: async (q) => {
      calls.choose.push(q);
      return { fallback: "off" };
    },
    yesno: async (q) => {
      calls.yesno.push(q);
      return { p: 0.95 };
    },
    ...over,
  };
  return { router: createRouter(deps), calls };
}

test("rung 0: a message that names a skill exactly picks it with no JEV call, any case", async () => {
  const { router, calls } = make();
  const r = await router.route("Please RUN Show Cloud Layer now");
  assert.ok("pick" in r);
  assert.equal(r.pick.id, "learned-cloud");
  assert.equal(r.via, "exact");
  assert.equal(calls.choose.length + calls.yesno.length, 0);
});

test("rung 0: the longest exact name wins", async () => {
  const { router } = make();
  const r = await router.route("run show cloud layer for all regions");
  assert.ok("pick" in r);
  assert.equal(r.pick.id, "learned-cloud-all");
});

test("irreversible skills are never offered and never picked, even by exact name", async () => {
  const offered: string[] = [];
  const { router } = make({
    choose: async (q) => (offered.push(...q.options.map((o) => o.id)), { pick: "learned-orders", confidence: 0.95, margin: 0.8 }),
  });
  const exact = await router.route("pay the invoice");
  assert.ok("none" in exact || exact.pick.id !== "learned-pay");
  await router.route("please pay the latest invoice and my orders list");
  assert.ok(!offered.includes("learned-pay"));
  assert.ok(offered.includes("learned-orders"));
});

test("rung 1 offers at most 8 by word overlap and rung 2 picks with a yes/no of at least 0.8", async () => {
  const many: RouteCandidate[] = Array.from({ length: 12 }, (_, i) => ({ id: `s${i}`, name: `orders report ${i}`, kind: "skill", description: "orders and reports", labels: [] }));
  let seen: string[] = [];
  const { router, calls } = make({
    candidates: () => [...many, ...SKILLS],
    choose: async (q) => ((seen = q.options.map((o) => o.id)), { pick: "learned-orders", confidence: 0.93, margin: 0.7, model: "jev-latest" }),
  });
  const r = await router.route("could you list my orders report");
  assert.ok(seen.length <= 8 && seen.length >= 1);
  assert.ok("pick" in r);
  assert.equal(r.via, "jev");
  assert.equal(r.confidence, 0.93);
  assert.equal(r.margin, 0.7);
  assert.equal(calls.yesno.length, 1);
});

test("a yes/no under 0.8 means none (not_exact)", async () => {
  const { router } = make({
    choose: async () => ({ pick: "learned-orders", confidence: 0.95, margin: 0.8 }),
    yesno: async () => ({ p: 0.79 }),
  });
  assert.deepEqual(await router.route("what about the orders list thing"), { none: true, reason: "not_exact" });
});

test("a choose fallback (none, low confidence, timeout) means none with that reason, and no yes/no is asked", async () => {
  for (const reason of ["none", "low_confidence", "timeout", "sensitive"]) {
    const { router, calls } = make({ choose: async () => ({ fallback: reason }) });
    assert.deepEqual(await router.route("what about my orders list"), { none: true, reason });
    assert.equal(calls.yesno.length, 0);
  }
});

test("a router slower than its limit answers none (timeout)", async () => {
  const { router } = make({ limitMs: 30, choose: () => new Promise(() => {}) });
  const t0 = Date.now();
  assert.deepEqual(await router.route("what about my orders list"), { none: true, reason: "timeout" });
  assert.ok(Date.now() - t0 < 500);
});

test("nothing close to the message means none without a JEV call; a throwing source is an error, never a throw", async () => {
  const a = make();
  assert.deepEqual(await a.router.route("what is the weather on mars"), { none: true, reason: "no_candidates" });
  assert.equal(a.calls.choose.length, 0);
  const b = make({ candidates: () => { throw new Error("disk"); } });
  assert.deepEqual(await b.router.route("open the order list"), { none: true, reason: "error" });
});

test("JEV sees only the owner's words, names and one-line descriptions", async () => {
  let state: unknown;
  let opts: unknown;
  const { router } = make({
    choose: async (q) => ((state = q.state), (opts = q.options), { pick: "learned-orders", confidence: 0.9, margin: 0.5 }),
  });
  await router.route("my orders list please");
  assert.deepEqual(Object.keys(state as object), ["message"]);
  for (const o of opts as Array<{ id: string; description: string }>) assert.deepEqual(Object.keys(o).sort(), ["description", "id"]);
});
