// D72 (Kheira v1.0.3): an installed Edge/Chrome app attaches its own window, never the newest other app window.
// The add-on answers with a real pane (pane_id, url, title, source, opened_by); it reports no app id, so the window is told by the
// app's start address (same site). Fakes only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { appNotReachableNoAnswer, appWindowNotIdentified } from "./auto.ts";
import { appWindowMatches, openBrowserApp, type AttachedApp } from "./browser_app.ts";

const START = "https://gods-eye.example/";
const A: AttachedApp = { pane_id: "p-a", url: "https://gods-eye.example/home", title: "Gods Eye", source: "browser_ext", opened_by: "ngom" };
const B: AttachedApp = { pane_id: "p-b", url: "https://other.example/", title: "Other app", source: "browser_ext", opened_by: "ngom" };

function rig(o: { appId?: string | null; startUrl?: string | null; answer: AttachedApp | ((attempt: number, elapsedMs: number) => Promise<AttachedApp>); detach?: (id: string) => Promise<unknown> | void }) {
  const detached: string[] = [];
  const asked: Array<Record<string, unknown>> = [];
  let clock = 1_000;
  const startClock = clock;
  return {
    detached,
    asked,
    run: () =>
      openBrowserApp({
        start: async () => ({ app: "Edge app" }),
        appId: o.appId === undefined ? "idA" : o.appId,
        ...(o.startUrl !== undefined ? { startUrl: o.startUrl } : {}),
        paired: () => true,
        attach: async (a) => {
          asked.push(a);
          return typeof o.answer === "function" ? o.answer(asked.length, clock - startClock) : o.answer;
        },
        detach: async (id: string) => {
          detached.push(id);
          await o.detach?.(id);
        },
        now: () => clock,
        sleep: async (ms: number) => {
          clock += ms;
        },
        machine: "build-box",
      }),
  };
}

test("D72: the add-on answers with the started app's window (same site as its start address) -> attached, nothing let go", async () => {
  const r = rig({ startUrl: START, answer: A });
  const out = await r.run();
  assert.equal(out.pane_id, "p-a");
  assert.equal(out.opened_in, "real_browser");
  assert.equal(out.note, undefined);
  assert.deepEqual(r.detached, []);
  assert.equal(r.asked[0]!.startUrl, START, "the add-on is told the start address");
  assert.equal(r.asked[0]!.appId, "idA");
});

test("D72: two installed-app windows, the add-on hands back the OTHER app's pane -> it is let go, nothing attached, plain note", async () => {
  const r = rig({ startUrl: START, answer: B });
  const out = await r.run();
  assert.deepEqual(r.detached, ["p-b"]);
  assert.equal(out.pane_id, undefined, "nothing attached");
  assert.equal(out.opened_in, undefined);
  assert.equal(out.note, appWindowNotIdentified("build-box"));
  assert.match(String(out.note), /opened on build-box/);
  assert.match(String(out.note), /could not tell which window/i);
});

test("D72: no start address -> nothing to compare, the pane is attached as before", async () => {
  const r = rig({ answer: B });
  const out = await r.run();
  assert.equal(out.pane_id, "p-b");
  assert.equal(out.note, undefined);
  assert.deepEqual(r.detached, []);
  assert.equal(r.asked[0]!.startUrl, undefined);
  const r2 = rig({ startUrl: null, answer: B });
  assert.equal((await r2.run()).pane_id, "p-b");
});

test("D72: the add-on found no window it could tell (rejects E_NOT_FOUND) -> plain note, no pane_id, nothing to detach", async () => {
  const r = rig({ startUrl: START, answer: async () => { throw Object.assign(new Error("the browser has no app window of that app to attach"), { code: "E_NOT_FOUND" }); } });
  const out = await r.run();
  assert.equal(out.pane_id, undefined);
  assert.equal(out.note, appWindowNotIdentified("build-box"));
  assert.deepEqual(r.detached, []);
});

test("D72: any other rejection keeps the 'did not answer' note", async () => {
  const r = rig({ startUrl: START, answer: async () => { throw new Error("timed out"); } });
  const out = await r.run();
  assert.equal(out.pane_id, undefined);
  assert.equal(out.note, appNotReachableNoAnswer("build-box"));
  assert.deepEqual(r.detached, []);
});

test("D72: appWindowMatches compares the window's page site with the start address (match / mismatch / unknown)", () => {
  assert.equal(appWindowMatches(A, { startUrl: "https://gods-eye.example/x" }), "match");
  assert.equal(appWindowMatches(A, { startUrl: "https://other.example/" }), "mismatch");
  assert.equal(appWindowMatches(A, { startUrl: null }), "unknown");
  assert.equal(appWindowMatches({ pane_id: "p" }, { startUrl: START }), "unknown", "a window with no address tells nothing");
  assert.equal(appWindowMatches(A, { startUrl: "not a url" }), "unknown");
});

test("D72: a window that cannot be let go (detach throws) still gives the plain note, nothing reported as attached", async () => {
  const r = rig({ startUrl: START, answer: B, detach: async () => { throw new Error("gone"); } });
  const out = await r.run();
  assert.deepEqual(r.detached, ["p-b"]);
  assert.equal(out.pane_id, undefined);
  assert.equal(out.note, appWindowNotIdentified("build-box"));
});

test("D72: the plain message names the machine and says the app opened", () => {
  const m = appWindowNotIdentified("build-box");
  assert.match(m, /build-box/);
  assert.match(m, /opened/);
  assert.doesNotMatch(m, /newest|E_[A-Z]+|pane/i);
});

test("D90: installed app window reported after 8 s -> attached on the first try", async () => {
  const r = rig({
    startUrl: START,
    answer: async (_attempt, elapsedMs) => {
      if (elapsedMs < 8_000) throw Object.assign(new Error("no app window yet"), { code: "E_NOT_FOUND" });
      return A;
    },
  });
  const out = await r.run();
  assert.equal(out.pane_id, "p-a");
  assert.equal(out.opened_in, "real_browser");
  assert.equal(out.note, undefined);
  assert.ok(r.asked.length > 1, "retried until the add-on reported the window");
  assert.deepEqual(r.detached, []);
});

test("D90: installed app window still not reported after 20 s -> stops waiting with plain note", async () => {
  const r = rig({
    startUrl: START,
    answer: async (_attempt, elapsedMs) => {
      if (elapsedMs < 25_000) throw Object.assign(new Error("no app window yet"), { code: "E_NOT_FOUND" });
      return A;
    },
  });
  const out = await r.run();
  assert.equal(out.pane_id, undefined);
  assert.equal(out.note, appWindowNotIdentified("build-box"));
});

// D90 review: an attach that starts just before the cut-off must not run past it (the add-on's own look/load wait is told only the time left).
function timedRig(o: { attachWaitMs: number; totalMs?: number; attach: (a: { waitMs?: number }, clock: { t: number }) => Promise<AttachedApp> }) {
  const clock = { t: 1_000 };
  const waits: number[] = [];
  return {
    clock,
    waits,
    run: () =>
      openBrowserApp({
        start: async () => ({ app: "Edge app" }),
        appId: "idA",
        startUrl: START,
        paired: () => true,
        attach: async (a) => {
          waits.push(a.waitMs ?? -1);
          return o.attach(a, clock);
        },
        now: () => clock.t,
        sleep: async (ms: number) => {
          clock.t += ms;
        },
        attachWaitMs: o.attachWaitMs,
        ...(o.totalMs !== undefined ? { totalMs: o.totalMs } : {}),
        machine: "build-box",
      }),
  };
}
const notFound = () => Object.assign(new Error("no app window yet"), { code: "E_NOT_FOUND" });

test("D90 review: each attach attempt is given only the time that is left; the run never passes its limit", async () => {
  // limit = since 1000 + 16000 = 17000; the first look uses 15000, so a last look may only have what is left (600), not a 2 s floor
  const r = timedRig({
    attachWaitMs: 16_000,
    attach: async (a, c) => {
      c.t += a.waitMs ?? 15_000; // the add-on uses all the time it is given
      throw notFound();
    },
  });
  const out = await r.run();
  assert.equal(out.pane_id, undefined);
  assert.equal(out.note, appWindowNotIdentified("build-box"));
  assert.ok(r.clock.t <= 17_000, `the run ended at ${r.clock.t}, past the limit 17000`);
  assert.ok(r.waits.length >= 2, "it did look again");
  assert.ok(r.waits.every((w) => w >= 1), "never told to wait 0 or less");
  assert.ok(r.waits[r.waits.length - 1]! <= 600, `the last look was given ${r.waits[r.waits.length - 1]} ms`);
});

test("D90 review: the limit used up exactly -> no more attach attempt is started", async () => {
  const r = timedRig({
    attachWaitMs: 15_000,
    attach: async (a, c) => {
      c.t += a.waitMs ?? 15_000;
      throw notFound();
    },
  });
  const out = await r.run();
  assert.equal(r.waits.length, 1, "no second look after the limit");
  assert.equal(out.note, appWindowNotIdentified("build-box"));
  assert.ok(r.clock.t <= 16_000);
});

test("D90 review: an attach that ignores the time it was given and hangs is cut off at the limit (plain 'did not answer' note)", async () => {
  const r = timedRig({ attachWaitMs: 60, totalMs: 60, attach: () => new Promise<AttachedApp>(() => {}) });
  const t0 = Date.now();
  const out = await r.run();
  assert.ok(Date.now() - t0 < 2_000, "it did not hang");
  assert.equal(out.pane_id, undefined);
  assert.equal(out.note, appNotReachableNoAnswer("build-box"));
});
