// T157: ledgered observations, drafted recommendations, the operator batch confirmation (spec 012).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PaneController } from "./pane.ts";
import { fakeCore } from "./fake.ts";
import { type Mode, modeDecision } from "./trust.ts";

const AGENT = "agent-a";
const gateFor = (mode: Mode | null, sop = { hit: false } as { hit: boolean }) => (act: Parameters<typeof modeDecision>[0]["act"]) => modeDecision({ mode, act, sop });

async function setup(mode: Mode | null, sop?: { hit: boolean }) {
  const core = fakeCore({ decision: "approve" });
  const ctl = new PaneController({ api: core.api, minion: "minion-1" });
  ctl.setModeGate(gateFor(mode, sop));
  const res = await ctl.open({ agentId: AGENT, sessionId: "s-1", url: "https://shop.example.test/orders", stamp: { mission_id: "m-1", task_id: "t-1" } });
  const id = res.pane.pane_id;
  const ref = async (name: string) => (await ctl.get(id)!.actor.driver.snapshot()).refs.find((x) => x.name === name)!.ref;
  return { core, ctl, id, ref };
}
const escalations = (core: ReturnType<typeof fakeCore>) => core.calls.filter((c) => c.method === "escalate");

describe("trust modes at the pane controller", () => {
  test("snapshot appends pane_observed with the stamp", async () => {
    const { core, ctl, id } = await setup(null);
    await ctl.snapshot(id, AGENT);
    const ev = core.sink.events.filter((e) => e.kind === "pane_observed");
    assert.equal(ev.length, 1);
    assert.deepEqual([ev[0]!.payload.kind, ev[0]!.payload.origin, ev[0]!.payload.mission_id, ev[0]!.payload.task_id], ["snapshot", "https://shop.example.test", "m-1", "t-1"]);
    assert.equal(typeof ev[0]!.payload.nodes, "number");
    await ctl.closeAll("stop");
  });

  test("screenshot appends pane_observed with a frame hash", async () => {
    const { core, ctl, id } = await setup(null);
    const r = await ctl.act(id, AGENT, { kind: "screenshot" } as never);
    assert.equal(r.ok, true);
    assert.equal(r.screenshot?.media_type, "image/jpeg");
    assert.ok(r.screenshot?.base64 && r.screenshot.base64.length > 0);
    const ev = core.sink.events.filter((e) => e.kind === "pane_observed" && e.payload.kind === "screenshot");
    assert.equal(ev.length, 1);
    assert.match(String(ev[0]!.payload.frame_hash), /^sha256:/);
    // Never write screenshot bytes or base64 to the ledger.
    assert.equal(JSON.stringify(core.sink.events).includes(r.screenshot!.base64), false);
    await ctl.closeAll("stop");
  });

  test("screenshot larger than 5 MB omits screenshot bytes from StepOutcome while ledger still holds sha256", async () => {
    const { core, ctl, id } = await setup(null);
    const pane = ctl.get(id)!;
    const huge = Buffer.alloc(5 * 1024 * 1024 + 1, 0x41).toString("base64");
    const origSend = pane.actor.driver.cdp.send.bind(pane.actor.driver.cdp);
    pane.actor.driver.cdp.send = (async (method: string, params?: unknown, opts?: unknown) => {
      if (method === "Page.captureScreenshot") return { data: huge };
      return origSend(method as never, params as never, opts as never);
    }) as typeof pane.actor.driver.cdp.send;
    const r = await ctl.act(id, AGENT, { kind: "screenshot" } as never);
    assert.equal(r.ok, true);
    assert.equal(r.screenshot, undefined);
    const ev = core.sink.events.filter((e) => e.kind === "pane_observed" && e.payload.kind === "screenshot");
    assert.equal(ev.length, 1);
    assert.match(String(ev[0]!.payload.frame_hash), /^sha256:/);
    await ctl.closeAll("stop");
  });

  test("read-only wait carries mode on its first pane_action", async () => {
    const { core, ctl, id } = await setup("operator");
    await ctl.act(id, AGENT, { kind: "wait", ms: 1 } as never);
    const pa = core.sink.events.filter((e) => e.kind === "pane_action");
    assert.ok(pa.length >= 1);
    assert.equal(pa[0]!.payload.mode, "operator");
    assert.ok(pa[0]!.payload.mode_rule);
    await ctl.closeAll("stop");
  });

  test("advisor: a click is drafted, one recommendation, nothing runs", async () => {
    const { core, ctl, id, ref } = await setup("advisor");
    const r = await ctl.act(id, AGENT, { kind: "click", ref: await ref("View order") }, { intent: "Open order 1042" });
    assert.equal(r.ok, false);
    assert.equal(r.result, "drafted");
    assert.equal(r.error?.code, "mode_drafted");
    assert.match(r.error!.message, /^Advisor mode: recommended action rec-\S+ drafted; the owner executes it\. Keep observing\.$/);
    assert.ok(!core.sink.log.some((l) => l.startsWith("cdp:Input.")));
    const pa = core.sink.events.filter((e) => e.kind === "pane_action");
    assert.deepEqual([pa.length, pa[0]!.payload.result, pa[0]!.payload.mode, pa[0]!.payload.mode_rule], [1, "drafted", "advisor", "advisor_draft"]);
    const recs = core.sink.events.filter((e) => e.kind === "mission_recommendation");
    assert.equal(recs.length, 1);
    const p = recs[0]!.payload;
    assert.deepEqual([p.mission_id, p.task_id, p.minion, p.pane_id, p.kind, p.source, p.text], ["m-1", "t-1", "minion-1", id, "click", "pane", "Open order 1042"]);
    assert.equal(escalations(core).length, 0);
    await ctl.closeAll("stop");
  });

  test("operator: a reversible click escalates app.act class none", async () => {
    const { core, ctl, id, ref } = await setup("operator");
    const r = await ctl.act(id, AGENT, { kind: "click", ref: await ref("View order") });
    assert.equal(r.ok, true, JSON.stringify(r));
    const esc = escalations(core);
    assert.equal(esc.length, 1);
    assert.equal((esc[0]!.params as { args: { class: string } }).args.class, "none");
    // class none is permitted by the default policy: confirm makes the core park it for a human.
    assert.equal((esc[0]!.params as { args: { confirm?: boolean } }).args.confirm, true);
    await ctl.closeAll("stop");
  });

  test("supervisor: SOP hit runs without approval; miss asks", async () => {
    const a = await setup("supervisor", { hit: true });
    assert.equal((await a.ctl.act(a.id, AGENT, { kind: "click", ref: await a.ref("View order") })).ok, true);
    assert.equal(escalations(a.core).length, 0);
    await a.ctl.closeAll("stop");
    const b = await setup("supervisor", { hit: false });
    assert.equal((await b.ctl.act(b.id, AGENT, { kind: "click", ref: await b.ref("View order") })).ok, true);
    assert.equal(escalations(b.core).length, 1);
    assert.equal((escalations(b.core)[0]!.params as { args: { confirm?: boolean } }).args.confirm, true);
    await b.ctl.closeAll("stop");
  });

  test("operator batch asks ONE confirmation, then runs its steps", async () => {
    const { core, ctl, id } = await setup("operator");
    const r = await ctl.act(id, AGENT, { kind: "batch", actions: [{ kind: "key", key: "Tab" }, { kind: "key", key: "Tab" }] } as never);
    assert.equal(r.ok, true, JSON.stringify(r));
    const esc = escalations(core);
    assert.equal(esc.length, 1);
    assert.match((esc[0]!.params as { args: { label: string } }).args.label, /^2 steps: /);
    assert.equal((esc[0]!.params as { args: { confirm?: boolean } }).args.confirm, true);
    await ctl.closeAll("stop");
  });

  test("gate set after open reaches the open pane at its next act", async () => {
    const { ctl, id, ref } = await setup(null);
    ctl.setModeGate(gateFor("advisor"));
    const r = await ctl.act(id, AGENT, { kind: "click", ref: await ref("View order") });
    assert.equal(r.error?.code, "mode_drafted");
    await ctl.closeAll("stop");
  });
});
