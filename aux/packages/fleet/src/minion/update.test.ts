// T176 minion updater: drain, apply, report, core restart resume.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createUpdater } from "./update.ts";

function setup(over: { running?: number[]; core?: any } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "upd-"));
  const events: any[] = [];
  const calls: any[] = [];
  const log: string[] = [];
  let clock = 0;
  const seq = over.running ?? [0];
  let i = 0;
  const intake = {
    pause: () => log.push("pause"),
    resume: () => log.push("resume"),
    running: () => seq[Math.min(i++, seq.length - 1)]!,
    cancelRunning: async () => (log.push("cancel"), 1),
  };
  const u = createUpdater({
    call: async (m, p) => (calls.push({ m, p }), over.core?.(m, p) ?? { ok: true, restart: false }),
    append: async (k, p) => (events.push({ k, ...(p as object) }), {}),
    intake, drainS: 10, stateFile: path.join(dir, "u.json"),
    now: () => new Date(clock), sleep: async (ms) => { clock += ms; },
  });
  return { u, events, calls, log, dir, state: path.join(dir, "u.json") };
}
const offer = (kind: "core" | "aux") => ({ offer_id: "o1", version: "1.2.0", drain_s: 10, targets: [{ name: "x", kind, ref: "sha256:a", sig_ref: "sha256:b" }] });

test("aux offer: draining, pause, waits, applying, release.apply, done, resume", async () => {
  const f = setup({ running: [2, 1, 0] });
  await f.u.onOffer(offer("aux"));
  assert.deepEqual(f.events.map((e) => e.phase), ["draining", "applying", "done"]);
  assert.deepEqual(f.log, ["pause", "resume"]);
  assert.equal(f.calls[0].m, "release.apply");
  assert.deepEqual(f.calls[0].p.targets[0], { name: "x", kind: "aux", ref: "sha256:a", sig_ref: "sha256:b" });
});

test("a target cut into parts reaches release.apply with its parts", async () => {
  const f = setup({ running: [0] });
  const o = offer("aux");
  (o.targets[0] as any).parts = ["sha256:p1", "sha256:p2"];
  await f.u.onOffer(o);
  assert.deepEqual(f.calls[0].p.targets[0], { name: "x", kind: "aux", ref: "sha256:a", sig_ref: "sha256:b", parts: ["sha256:p1", "sha256:p2"] });
});

test("cancels the running task when drain_s passes", async () => {
  const f = setup({ running: [1] });
  await f.u.onOffer(offer("aux"));
  assert.deepEqual(f.log, ["pause", "cancel", "resume"]);
  assert.equal(f.events[1].drained_tasks, 1);
});

test("core offer keeps the state file; resume reports done when versions match", async () => {
  const f = setup({ core: (m: string) => (m === "release.apply" ? { ok: true, restart: true } : { core_version: "1.2.0", node_id: "n1" }) });
  await f.u.onOffer(offer("core"));
  assert.deepEqual(f.events.map((e) => e.phase), ["draining", "applying"]);
  assert.ok(fs.existsSync(f.state));
  await f.u.resume();
  assert.equal(f.events.at(-1).phase, "done");
  assert.ok(!fs.existsSync(f.state));
  assert.equal(f.log.at(-1), "resume");
});

test("resume reports failed on a version mismatch; apply error reports failed and resumes intake", async () => {
  const f = setup({ core: (m: string) => (m === "release.apply" ? { ok: true, restart: true } : { core_version: "1.1.0", node_id: "n1" }) });
  await f.u.onOffer(offer("core"));
  await f.u.resume();
  assert.equal(f.events.at(-1).phase, "failed");
  const g = setup({ core: () => { throw new Error("bad sig"); } });
  await g.u.onOffer(offer("aux"));
  assert.equal(g.events.at(-1).phase, "failed");
  assert.match(g.events.at(-1).error, /bad sig/);
  assert.equal(g.log.at(-1), "resume");
});

test("R113g F8: the update offer is saved whole (temp file + rename), so a read after the core restart is never half a file", async () => {
  let seen: any;
  let folder: string[] = [];
  const f = setup({
    core: (m: string) => {
      if (m !== "release.apply") return { core_version: "1.2.0", node_id: "n1" };
      seen = JSON.parse(fs.readFileSync(path.join(f.dir, "u.json"), "utf8"));
      folder = fs.readdirSync(f.dir);
      return { ok: true, restart: true };
    },
  });
  const big = { ...offer("core"), note: "x".repeat(300_000) };
  await f.u.onOffer(big);
  assert.equal(seen.offer_id, "o1");
  assert.equal(seen.note.length, 300_000);
  assert.deepEqual(folder, ["u.json"]);
  await f.u.resume();
  assert.equal(f.events.at(-1).phase, "done");
});
