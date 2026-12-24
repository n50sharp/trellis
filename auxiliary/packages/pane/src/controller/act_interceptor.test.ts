// N16b: PaneActor.use(interceptor) -> dispose. The learning code (exploring checks, download refusal, off-site bounce,
// feature capture) used to replace actor.act and actor.driver.snapshot and put them back by hand; it now registers an
// interceptor. These pin the order, the dispose and the refusal outcome the old patch gave.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeCore } from "./fake.ts";
import { PaneController } from "./pane.ts";
import { useActInterceptor, type ActCall, type ActInterceptor, type ActOutcome } from "./act.ts";

const AGENT = "agent-a";
const GO = { kind: "navigate", url: "https://shop.example/cart" } as never;

async function openPane() {
  const core = fakeCore({ decision: "never" });
  const ctl = new PaneController({ api: core.api });
  const res = await ctl.open({ agentId: AGENT, sessionId: "s-1", url: "https://shop.example/orders", stamp: { mission_id: "m-1", task_id: "t-1" } });
  const id = res.pane.pane_id;
  const actor = ctl.get(id)!.actor;
  const navigated = (from: number): boolean => core.sink.log.slice(from).some((l) => /Page\.navigate/.test(l));
  return { core, ctl, id, actor, navigated };
}

function logger(name: string, log: string[]): ActInterceptor {
  return {
    before: () => void log.push(`${name}:before`),
    after: () => void log.push(`${name}:after`),
  };
}

test("N16b: interceptors run in registration order, before on the way in and after on the way out", async () => {
  const t = await openPane();
  const log: string[] = [];
  t.actor.use(logger("one", log));
  t.actor.use(logger("two", log));
  const before = t.core.sink.log.length;
  await t.ctl.act(t.id, AGENT, GO);
  assert.deepEqual(log, ["one:before", "two:before", "two:after", "one:after"]);
  assert.ok(t.navigated(before), "the pane's own act still ran");
});

test("N16b: dispose removes only its own interceptor, and a second dispose does nothing", async () => {
  const t = await openPane();
  const log: string[] = [];
  const offOne = t.actor.use(logger("one", log));
  t.actor.use(logger("two", log));
  offOne();
  offOne();
  await t.ctl.act(t.id, AGENT, GO);
  assert.deepEqual(log, ["two:before", "two:after"]);
});

test("N16b: a refusing before() is the act's answer, as the old patch gave it; the page is not touched", async () => {
  const t = await openPane();
  const log: string[] = [];
  // exactly the outcome the old hookActor patch returned for a refused exploring step
  const refusal = { ok: false, result: "refused", summary: "that would change something", error: { code: "E_EXPLORE_REFUSED", message: "that would change something. This is exploring: it only looks around the app." } } as unknown as ActOutcome;
  const seen: ActOutcome[] = [];
  t.actor.use({ before: () => void log.push("outer:before"), after: (_c, out) => void seen.push(out) });
  t.actor.use({ before: () => refusal });
  t.actor.use(logger("inner", log));
  const before = t.core.sink.log.length;
  const out = await t.ctl.act(t.id, AGENT, GO);
  assert.deepEqual(out, refusal);
  assert.deepEqual(log, ["outer:before"], "an interceptor after the refusing one does not run");
  assert.deepEqual(seen, [refusal], "an interceptor before it sees the refusal on the way out");
  assert.equal(t.navigated(before), false);
});

test("N16b: after() may replace the outcome; call.act runs the pane's own act past every interceptor", async () => {
  const t = await openPane();
  let befores = 0;
  t.actor.use({
    before: () => void befores++,
    after: async (call: ActCall, out) => {
      if ((call.request as { url?: string }).url !== "https://shop.example/cart") return;
      await call.act({ kind: "navigate", url: "https://shop.example/orders" } as never); // e.g. going back to the app's page
      return { ...out, summary: "went back" };
    },
  });
  const out = await t.ctl.act(t.id, AGENT, GO);
  assert.equal(out.summary, "went back");
  assert.equal(befores, 1, "the follow-up act does not go through the interceptors again");
});

test("N16b: every look at the page reaches onSnapshot; a failing onSnapshot never breaks the look", async () => {
  const t = await openPane();
  const views: string[] = [];
  t.actor.use({ onSnapshot: () => { throw new Error("cannot read it"); } });
  const off = t.actor.use({ onSnapshot: (v) => void views.push(v.url) });
  const snap = await t.actor.driver.snapshot();
  assert.ok(snap.url);
  await t.actor.freshSnapshot();
  assert.equal(views.length, 2);
  off();
  await t.actor.driver.snapshot();
  assert.equal(views.length, 2, "a disposed interceptor sees no more looks");
});

test("N16b: useActInterceptor on an actor without use() wraps its act once and puts the original back with the last dispose", async () => {
  const log: string[] = [];
  const view = { url: "https://shop.example/", title: "Shop" };
  const actor = {
    driver: { snapshot: async () => view },
    act: async (req: unknown) => {
      log.push(`act:${(req as { kind: string }).kind}`);
      return { ok: true, summary: "done" };
    },
  };
  const original = actor.act;
  const looks: unknown[] = [];
  const offOne = useActInterceptor(actor, { before: () => void log.push("one:before"), onSnapshot: (v) => void looks.push(v) });
  const offTwo = useActInterceptor(actor, { before: (c) => (c.request as { kind: string }).kind === "type" ? { ok: false, summary: "no typing" } : undefined });
  assert.notEqual(actor.act, original);
  assert.deepEqual(await actor.act({ kind: "type" }), { ok: false, summary: "no typing" });
  await actor.act({ kind: "click" });
  await actor.driver.snapshot();
  assert.deepEqual(log, ["one:before", "one:before", "act:click"]);
  assert.deepEqual(looks, [view]);
  offOne();
  assert.notEqual(actor.act, original, "still wrapped while one interceptor is left");
  offTwo();
  assert.equal(actor.act, original, "the pane's own act is back");
});

test("N16b: a wrapper another hook put on top of a stand-in's act is kept when the last interceptor goes", async () => {
  const actor = { driver: { snapshot: async () => ({}) }, act: async (_req: unknown) => ({ ok: true, summary: "done" }) };
  const off = useActInterceptor(actor, {});
  const under = actor.act;
  const onTop = async (req: unknown) => ({ ...(await under(req)), summary: "on top" });
  actor.act = onTop;
  off();
  assert.equal(actor.act, onTop, "the other hook's wrapper is not removed");
  assert.equal((await actor.act({ kind: "click" })).summary, "on top");
  // a later interceptor reuses the list under it
  const seen: string[] = [];
  const again = useActInterceptor(actor, { before: () => void seen.push("again") });
  await actor.act({ kind: "click" });
  assert.deepEqual(seen, ["again"]);
  again();
});

test("N16b: useActInterceptor on a PaneActor registers through use(), the act itself stays the class's", async () => {
  const t = await openPane();
  const own = Object.prototype.hasOwnProperty.call(t.actor, "act");
  const off = useActInterceptor(t.actor, {});
  assert.equal(Object.prototype.hasOwnProperty.call(t.actor, "act"), own, "nothing is patched on a PaneActor");
  off();
});
