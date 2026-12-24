// The real mission web router serves the four flow pages and the flow bar, and forwards /mission by flow state
// (spec 015 design decision 1, scenario 7).
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { flowState } from "../welcome/flow.ts";
import { createMissionHandler } from "./index.ts";

async function withServer(flow: ReturnType<typeof flowState> | null, fn: (base: string) => Promise<void>): Promise<void> {
  const handler = createMissionHandler(
    flow === null
      ? { service: null }
      : { welcome: { welcome: {} as never, flow: { get: async () => flow }, owner: () => "owner@example.test" } },
  );
  const server = http.createServer((req, res) => {
    handler.handle(req, res).then((done) => {
      if (!done) { res.writeHead(404); res.end(); }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const base = { setup_complete: true, welcome_done: true, mission_id: "m1", team: { size: 2, joined: 1 }, machines_online: 1 };

test("serves the four pages, the flow bar module and its css with the right types", async () => {
  await withServer(flowState(base), async (url) => {
    for (const [p, type] of [
      ["welcome.html", "text/html"],
      ["mission-setup.html", "text/html"],
      ["team.html", "text/html"],
      ["operate.html", "text/html"],
      ["flow-nav.mjs", "text/javascript"],
      ["flow-nav.css", "text/css"],
    ] as const) {
      const r = await fetch(`${url}/mission/static/${p}`);
      assert.equal(r.status, 200, p);
      assert.match(r.headers.get("content-type") ?? "", new RegExp(`^${type}`), p);
    }
    // Old landing and setup addresses redirect (302) to the current flow page.
    for (const oldPath of ["/mission/", "/mission/index.html", "/mission/static/index.html", "/mission/static/setup.html"]) {
      const r = await fetch(`${url}${oldPath}`, { redirect: "manual" });
      assert.equal(r.status, 302, oldPath);
      assert.equal(r.headers.get("location"), "/mission/static/operate.html", oldPath);
    }
    // Deleted old-page assets are no longer served.
    for (const gone of ["mission.mjs", "mission.css", "board.mjs", "plan-steps.mjs", "setup.css"]) {
      const r = await fetch(`${url}/mission/static/${gone}`);
      assert.equal(r.status, 404, gone);
    }
  });
});

test("/mission forwards by flow state", async () => {
  const cases: Array<[string, Partial<typeof base>, string | null]> = [
    ["no welcome", { setup_complete: false, welcome_done: false, mission_id: null, team: { size: 0, joined: 0 } }, "/mission/static/welcome.html"],
    ["welcome, no mission", { setup_complete: false, mission_id: null, team: { size: 0, joined: 0 } }, "/mission/static/mission-setup.html"],
    ["mission, no team", { setup_complete: false, team: { size: 2, joined: 0 } }, "/mission/static/team.html"],
    ["steps done, Finish not pressed", { setup_complete: false }, "/mission/static/team.html"],
    ["complete, nothing online", { machines_online: 0 }, null],
    ["complete, mission gone", { mission_id: null }, null],
    ["all done", {}, null],
  ];
  for (const [name, patch, want] of cases) {
    await withServer(flowState({ ...base, ...patch }), async (url) => {
      const r = await fetch(`${url}/mission`, { redirect: "manual" });
      assert.equal(r.status, 302, name);
      const r2 = await fetch(`${url}${r.headers.get("location")}`, { redirect: "manual" });
      assert.equal(r2.status, 302, name);
      assert.equal(r2.headers.get("location"), want ?? "/mission/static/operate.html", name);
      if (!want) {
        const r3 = await fetch(`${url}/mission/static/operate.html`, { redirect: "manual" });
        assert.equal(r3.status, 200, name);
        assert.match(r3.headers.get("content-type") ?? "", /text\/html/);
      }
    });
  }
});

test("GET /mission/api/flow answers from the flow port", async () => {
  await withServer(flowState(base), async (url) => {
    const body = (await (await fetch(`${url}/mission/api/flow`)).json()) as { step: string };
    assert.equal(body.step, "operate");
  });
});

test("late-bound service.welcome forwards /mission/ and the legacy setup page by step", async () => {
  const flow = flowState({ ...base, setup_complete: false, welcome_done: false, mission_id: null, team: { size: 0, joined: 0 } });
  const service = { welcome: { welcome: {} as never, flow: { get: async () => flow }, owner: () => "owner@example.test" } };
  const handler = createMissionHandler({ service: service as never });
  const server = http.createServer((req, res) => {
    handler.handle(req, res).then((done) => { if (!done) { res.writeHead(404); res.end(); } });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const p of ["/mission/", "/mission/static/setup.html"]) {
      const r = await fetch(url + p, { redirect: "manual" });
      assert.equal(r.status, 302, p);
      assert.equal(r.headers.get("location"), "/mission/static/welcome.html", p);
    }
  } finally {
    server.close();
  }
});

test("operate.html forwards to the current step before Finish and opens after it; settings pages stay reachable", async () => {
  const pre = { setup_complete: false };
  const cases: Array<[string, Partial<typeof base>, string]> = [
    ["no welcome", { ...pre, welcome_done: false, mission_id: null, team: { size: 0, joined: 0 } }, "/mission/static/welcome.html"],
    ["no mission", { ...pre, mission_id: null, team: { size: 0, joined: 0 } }, "/mission/static/mission-setup.html"],
    ["no finish", pre, "/mission/static/team.html"],
  ];
  for (const [name, patch, want] of cases) {
    await withServer(flowState({ ...base, ...patch }), async (url) => {
      const r = await fetch(`${url}/mission/static/operate.html`, { redirect: "manual" });
      assert.equal(r.status, 302, name);
      assert.equal(r.headers.get("location"), want, name);
      assert.equal((await fetch(`${url}/mission/static/setup.html`, { redirect: "manual" })).headers.get("location"), want, name);
    });
  }
  await withServer(flowState({ ...base, machines_online: 0 }), async (url) => {
    assert.equal((await fetch(`${url}/mission/static/operate.html`, { redirect: "manual" })).status, 200);
    for (const p of ["welcome.html", "mission-setup.html", "team.html"]) assert.equal((await fetch(`${url}/mission/static/${p}`, { redirect: "manual" })).status, 200, p);
  });
});

test("minion flow forwards to the join page before Finish", async () => {
  await withServer(flowState({ ...base, role: "minion", setup_complete: false, join: { state: "none" } }), async (url) => {
    const r = await fetch(`${url}/mission/static/operate.html`, { redirect: "manual" });
    assert.equal(r.headers.get("location"), "/mission/static/join.html");
    assert.equal((await fetch(`${url}/mission/`, { redirect: "manual" })).headers.get("location"), "/mission/static/join.html");
  });
});

// ---- Static page & web asset tests (merged from static-page.test.ts) ----

test("R113a: legacy /mission/ and setup.html redirect even without welcome, and deleted assets return 404", async () => {
  await withServer(null, async (baseUrl) => {
    for (const oldPath of ["/mission/", "/mission/index.html", "/mission/static/index.html", "/mission/static/setup.html"]) {
      const res = await fetch(`${baseUrl}${oldPath}`, { redirect: "manual" });
      assert.equal(res.status, 302, oldPath);
      assert.equal(res.headers.get("location"), "/mission/static/operate.html", oldPath);
    }
    for (const gone of ["mission.mjs", "mission.css", "board.mjs", "plan-steps.mjs", "setup.css"]) {
      const res = await fetch(`${baseUrl}/mission/static/${gone}`);
      assert.equal(res.status, 404, gone);
    }
  });
});

test("R56: GET /mission/static/img/startup.jpg, startup.mjs, and startup.css are served with right content types", async () => {
  await withServer(null, async (baseUrl) => {
    const imgRes = await fetch(`${baseUrl}/mission/static/img/startup.jpg`);
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.headers.get("content-type"), "image/jpeg");
    const imgBytes = new Uint8Array(await imgRes.arrayBuffer());
    assert.ok(imgBytes.byteLength > 1000 && imgBytes.byteLength < 300 * 1024, "startup.jpg should be non-empty and under 300 KB");

    const jsRes = await fetch(`${baseUrl}/mission/static/startup.mjs`);
    assert.equal(jsRes.status, 200);
    assert.equal(jsRes.headers.get("content-type"), "text/javascript; charset=utf-8");

    const cssRes = await fetch(`${baseUrl}/mission/static/startup.css`);
    assert.equal(cssRes.status, 200);
    assert.equal(cssRes.headers.get("content-type"), "text/css; charset=utf-8");

    const bgRes = await fetch(`${baseUrl}/mission/static/background.css`);
    assert.equal(bgRes.status, 200);
    assert.equal(bgRes.headers.get("content-type"), "text/css; charset=utf-8");
    const bgCss = await bgRes.text();
    assert.doesNotMatch(bgCss, /0\.78|0\.86/, "D31: overlay must stay light enough to see the picture");
    assert.match(bgCss, /linear-gradient\(rgba\(28, 18, 13, 0\.40\), rgba\(20, 12, 8, 0\.56\)\)/, "D37: overlay back to 0.40-0.56 so the war-room picture shows");
  });
});

test("R70/D35: GET /mission/static/start-bar.css is served as CSS and operate.html links it", async () => {
  await withServer(null, async (baseUrl) => {
    const cssRes = await fetch(`${baseUrl}/mission/static/start-bar.css`);
    assert.equal(cssRes.status, 200);
    assert.equal(cssRes.headers.get("content-type"), "text/css; charset=utf-8");
    assert.match(await cssRes.text(), /\.start-bar/);
    const htmlRes = await fetch(`${baseUrl}/mission/static/operate.html`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /href="\.\/start-bar\.css"/);
    assert.match(html, /id="start-mission-btn"/);
  });
});
