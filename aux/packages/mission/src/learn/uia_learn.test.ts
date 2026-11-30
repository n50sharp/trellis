// R75-8: the desktop learn session: Apprentice only, one approval, elevated refused, cap, candidate + replay-once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { UiaLearnService, uiaApprovalText, type UiaLearnPorts, type UiaWinRef } from "./uia_learn.ts";
import type { UiaRecEvent } from "./uia_record.ts";

const pad: UiaWinRef = { handle: "200", title: "owner-notes.txt - Notepad", className: "Notepad", process: "Notepad", pid: 9001 };
let t = 5_000;
const e = (o: Partial<UiaRecEvent> & Pick<UiaRecEvent, "kind">): UiaRecEvent => ({ t: (t += 20), controlType: "Button", automationId: "", name: "", className: "", ...o });

function rig(over: Partial<UiaLearnPorts> = {}) {
  const log: string[] = [];
  const audits: { kind: string; payload: Record<string, unknown> }[] = [];
  let sink: ((x: UiaRecEvent) => void) | undefined;
  let closed: (() => void) | undefined;
  let timerFn: (() => void) | undefined;
  const ports: UiaLearnPorts = {
    mode: () => "advisor",
    machine: () => "effibit01",
    find: async (q) => (q.cls === "Notepad" || q.process === "Notepad" ? [pad] : []),
    elevated: async () => false,
    ownerNames: async () => ["owner-notes.txt"],
    approve: async (r) => (log.push(`approve: ${r.what}`), { approved: true }),
    record: async (_w, on, onClosed) => ((sink = on), (closed = onClosed), log.push("record"), { stop: async () => void log.push("record.stop") }),
    validate: (raw) => (raw && typeof raw === "object" ? { ok: true } : { ok: false, reason: "bad" }),
    verify: async (_op, args) => (log.push(`verify ${JSON.stringify(args)}`), { ok: true }),
    audit: (kind, payload) => void audits.push({ kind, payload }),
    ...over,
  };
  const svc = new UiaLearnService({ ports, newId: () => "ul-1", timer: (fn) => ((timerFn = fn), () => void (timerFn = undefined)) });
  const teach = () => {
    sink!(e({ kind: "invoke", automationId: "AddButton", name: "Add New Tab" }));
    sink!(e({ kind: "select", controlType: "TabItem", name: "Untitled" }));
    t += 2000;
    for (const v of ["h", "hi", "hi 7"]) sink!(e({ kind: "value", controlType: "Document", name: "Text editor", value: v }));
  };
  return { svc, log, audits, teach, closed: () => closed!(), fireCap: () => timerFn!(), ports };
}

test("refused outside Apprentice, for an unknown window, and for an elevated app, each with a plain reason", async () => {
  await assert.rejects(rig({ mode: () => "operator" }).svc.start({ window: { cls: "Notepad" } }), /Learning needs Apprentice mode/);
  await assert.rejects(rig().svc.start({ window: { cls: "Nothing" } }), /not open on this desktop/);
  await assert.rejects(rig().svc.start({ window: {} }), /say which window/);
  const el = rig({ elevated: async () => true });
  await assert.rejects(el.svc.start({ window: { cls: "Notepad" } }), /runs as administrator; Trellis cannot drive it/);
  assert.equal(el.log.some((l) => l.startsWith("approve")), false); // no card for something that cannot work
});

test("one approval card in plain words; a denial records nothing", async () => {
  const no = rig({ approve: async () => ({ approved: false, message: "not now" }) });
  await assert.rejects(no.svc.start({ window: { cls: "Notepad" } }), /did not approve/);
  assert.equal(no.log.includes("record"), false);
  const ok = rig();
  const s = await ok.svc.start({ window: { cls: "Notepad" }, app_name: "Notepad" });
  assert.equal(s.state, "learning");
  assert.equal(ok.log[0], `approve: ${uiaApprovalText("Notepad", "effibit01", 10)}`);
  assert.match(ok.log[0]!, /for up to 10 minutes/);
  await assert.rejects(ok.svc.start({ window: { cls: "Notepad" } }), /already learning/);
});

test("stop: the steps become one candidate op, validated by the gate and replayed once", async () => {
  const r = rig();
  const s = await r.svc.start({ window: { cls: "Notepad" }, app_name: "Notepad" });
  r.teach();
  assert.equal(r.svc.active()[0]!.steps, 1);
  const out = await r.svc.stop(s.id, { name: "pad_echo", description: "Type a line into a new Notepad tab and read it back", slots: [{ param: "n", sample: 7 }] });
  assert.equal(out.reason, "owner");
  assert.equal(out.candidate.ok, true, out.candidate.ok ? "" : out.candidate.reason);
  assert.deepEqual(out.verified, { ok: true });
  assert.match(out.message, /replayed once and it works/);
  assert.ok(r.log.some((l) => l.startsWith("verify")));
  assert.deepEqual(r.audits.map((a) => a.kind), ["learn_uia_started", "learn_uia_stopped"]);
  assert.equal(JSON.stringify(r.audits).includes("hi 7"), false); // the ledger gets counts, never the typed text
  assert.equal(r.svc.active().length, 0);
  assert.equal(await r.svc.stop(s.id, { name: "x", description: "y" }).catch(() => "gone"), "gone");
});

test("the 10-minute cap ends it; the op is not made without a name", async () => {
  const r = rig();
  await r.svc.start({ window: { cls: "Notepad" } });
  r.teach();
  r.fireCap();
  await r.svc.stopAll();
  assert.equal(r.svc.active().length, 0);
  assert.ok(r.log.includes("record.stop"));
  assert.equal(r.audits.at(-1)!.kind, "learn_uia_stopped");
  assert.equal(r.audits.at(-1)!.payload["reason"], "cap");
  assert.equal(r.audits.at(-1)!.payload["op"], null);
});

test("the window closing ends the session, and a failed replay is reported, not hidden", async () => {
  const r = rig({ verify: async () => ({ ok: false, message: "control not found: Button id=AddButton" }) });
  const s = await r.svc.start({ window: { cls: "Notepad" } });
  r.teach();
  const p = r.svc.stop(s.id, { name: "pad_echo", description: "d" });
  const out = await p;
  assert.equal(out.verified?.ok, false);
  assert.match(out.message, /replay failed: control not found/);
  const r2 = rig();
  await r2.svc.start({ window: { cls: "Notepad" } });
  r2.closed();
  await new Promise((res) => setImmediate(res));
  assert.equal(r2.svc.active().length, 0);
  assert.equal(r2.audits.at(-1)!.payload["reason"], "window_closed");
});
