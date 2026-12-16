// Tests for mic_permission.ts and static/mic-permission.html (V13S, Talk in the add-on side panel).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const load = async (): Promise<any> => import("./mic_permission.ts" as string);
const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise<void>((r) => setImmediate(r));
};
const navWith = (perm: { state: string }) => ({
  permissions: {
    query: async (q: { name: string }) => {
      assert.equal(q.name, "microphone");
      return { state: perm.state };
    },
  },
});

test("mic: the two messages", async () => {
  const m = await load();
  assert.equal(m.MIC_WAITING, "Allow the microphone in the tab that just opened.");
  assert.equal(m.MIC_DENIED, "The microphone is not allowed for the Kheira add-on. Click Talk to try again.");
});

for (const state of ["granted", "prompt", "denied"]) {
  test(`mic: microphonePermissionState returns ${state}`, async () => {
    const m = await load();
    assert.equal(await m.microphonePermissionState(navWith({ state })), state);
  });
}

test("mic: microphonePermissionState is unknown without permissions or when query rejects", async () => {
  const m = await load();
  assert.equal(await m.microphonePermissionState({}), "unknown");
  assert.equal(await m.microphonePermissionState({ permissions: { query: async () => Promise.reject(new Error("no")) } }), "unknown");
});

for (const [name, nav] of [["granted", navWith({ state: "granted" })], ["unknown", {}]] as const) {
  test(`mic: ensureMicrophone with ${name} is granted at once, opens nothing`, async () => {
    const m = await load();
    let opened = 0;
    let waiting = 0;
    const r = await m.ensureMicrophone({ nav, open: async () => void opened++, onWaiting: () => void waiting++, signal: new AbortController().signal });
    assert.equal(r, "granted");
    assert.equal(opened, 0);
    assert.equal(waiting, 0);
  });
}

async function startEnsure(t: any, state: string) {
  const m = await load();
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const perm = { state };
  const counts = { open: 0, waiting: 0 };
  const ac = new AbortController();
  let result: string | undefined;
  void m
    .ensureMicrophone({ nav: navWith(perm), open: async () => void counts.open++, onWaiting: () => void counts.waiting++, signal: ac.signal })
    .then((v: string) => {
      result = v;
    });
  await flush();
  const advance = async (ms: number) => {
    for (let done = 0; done < ms; done += 500) {
      t.mock.timers.tick(500);
      await flush();
    }
  };
  return { perm, counts, ac, advance, result: () => result };
}

for (const state of ["prompt", "denied"]) {
  test(`mic: ensureMicrophone from ${state} opens once and resolves granted when allowed`, async (t) => {
    const h = await startEnsure(t, state);
    assert.deepEqual(h.counts, { open: 1, waiting: 1 });
    await h.advance(5000);
    assert.equal(h.result(), undefined);
    h.perm.state = "granted";
    await h.advance(1500);
    assert.equal(h.result(), "granted");
    assert.deepEqual(h.counts, { open: 1, waiting: 1 });
  });
}

test("mic: ensureMicrophone is denied after 60 s, not before", async (t) => {
  const h = await startEnsure(t, "prompt");
  await h.advance(58_000);
  assert.equal(h.result(), undefined);
  await h.advance(4000);
  assert.equal(h.result(), "denied");
  assert.deepEqual(h.counts, { open: 1, waiting: 1 });
});

test("mic: ensureMicrophone is stopped as soon as the signal aborts, with no timer advance", async (t) => {
  const h = await startEnsure(t, "prompt");
  assert.equal(h.result(), undefined);
  h.ac.abort();
  await flush();
  assert.equal(h.result(), "stopped");
});

test("mic: openTab opens an active tab", async () => {
  const m = await load();
  const created: unknown[] = [];
  const opened: unknown[][] = [];
  await m.openTab("chrome-extension://abc/mic-permission.html", { tabs: { create: async (o: unknown) => void created.push(o) } }, { open: (...a: unknown[]) => void opened.push(a) });
  assert.deepEqual(created, [{ url: "chrome-extension://abc/mic-permission.html", active: true }]);
  assert.deepEqual(opened, []);
});

test("mic: openTab falls back to window.open when tabs.create rejects", async () => {
  const m = await load();
  const opened: unknown[][] = [];
  await m.openTab("chrome-extension://abc/mic-permission.html", { tabs: { create: async () => Promise.reject(new Error("no tabs")) } }, { open: (...a: unknown[]) => void opened.push(a) });
  assert.deepEqual(opened, [["chrome-extension://abc/mic-permission.html", "_blank", "noopener,noreferrer"]]);
});

function pageFakes(getUserMedia: (c: unknown) => Promise<unknown>, userAgent: string) {
  const els = new Map<string, { textContent: string; handlers: Record<string, Array<() => unknown>>; addEventListener(t: string, fn: () => unknown): void }>();
  const get = (id: string) => {
    let e = els.get(id);
    if (!e) {
      const handlers: Record<string, Array<() => unknown>> = {};
      e = { textContent: "", handlers, addEventListener: (t, fn) => void (handlers[t] ??= []).push(fn) };
      els.set(id, e);
    }
    return e;
  };
  const doc = { getElementById: get, querySelector: (s: string) => get(s.replace(/^#/, "")) };
  const nav = { userAgent, mediaDevices: { getUserMedia } };
  const click = async (id: string) => {
    for (const fn of get(id).handlers.click ?? []) fn();
    await flush();
  };
  return { doc, nav, get, click };
}

test("mic page: Allow asks for audio once and stops every track", async () => {
  const m = await load();
  const asked: unknown[] = [];
  let stopped = 0;
  const f = pageFakes(async (c) => {
    asked.push(c);
    return { getTracks: () => [{ stop: () => void stopped++ }, { stop: () => void stopped++ }] };
  }, "Chrome/140");
  m.mountMicPermissionPage(f.doc, f.nav, () => {});
  assert.deepEqual(asked, []);
  await f.click("mic-allow-btn");
  assert.deepEqual(asked, [{ audio: true }]);
  assert.equal(stopped, 2);
  assert.equal(f.get("mic-status").textContent, "The microphone is allowed. Go back to the Kheira side panel.");
});

test("mic page: a refused microphone says how to allow it", async () => {
  const m = await load();
  const f = pageFakes(async () => Promise.reject(new Error("NotAllowedError")), "Chrome/140");
  m.mountMicPermissionPage(f.doc, f.nav, () => {});
  await f.click("mic-allow-btn");
  assert.equal(f.get("mic-status").textContent, "The browser did not allow the microphone. Press Open microphone settings, allow it, then try again.");
});

for (const [ua, url] of [
  ["Mozilla/5.0 Chrome/140 Safari/537.36 Edg/140.0", "edge://settings/content/microphone"],
  ["Mozilla/5.0 Chrome/140 Safari/537.36", "chrome://settings/content/microphone"],
] as const) {
  test(`mic page: Open microphone settings goes to ${url}`, async () => {
    const m = await load();
    const opened: string[] = [];
    const f = pageFakes(async () => ({ getTracks: () => [] }), ua);
    m.mountMicPermissionPage(f.doc, f.nav, (u: string) => void opened.push(u));
    await f.click("mic-settings-btn");
    assert.deepEqual(opened, [url]);
  });
}

test("mic page: static HTML has the ids, labels, module script and no inline script", () => {
  const html = readFileSync(resolve(import.meta.dirname, "../static/mic-permission.html"), "utf8");
  assert.match(html, /\bdata-mic-permission-page\b/);
  assert.match(html, /id="mic-allow-btn"[^>]*>\s*Allow microphone\s*</);
  assert.match(html, /id="mic-settings-btn"[^>]*>\s*Open microphone settings\s*</);
  assert.match(html, /id="mic-status"/);
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.some((s) => /type="module"/.test(s[1]!) && /src="mic_permission\.js"/.test(s[1]!)));
  for (const s of scripts) {
    assert.match(s[1]!, /\bsrc=/, "no inline script (MV3)");
    assert.equal(s[2]!.trim(), "");
  }
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, "no inline event handlers (MV3)");
});
