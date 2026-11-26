// T213: the real mission web router serves the four flow pages and the flow bar, and forwards /mission by flow state
// (spec 015 design decision 1, scenario 7).
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { flowState } from "../welcome/flow.ts";
import { createMissionHandler } from "./routes.ts";

async function withServer(flow: ReturnType<typeof flowState>, fn: (base: string) => Promise<void>): Promise<void> {
  const handler = createMissionHandler({
    welcome: { welcome: {} as never, flow: { get: async () => flow }, owner: () => "owner@example.test" },
  });
  const server = http.createServer((req, res) => {
    handler.handle(req, res).then((done) => {
      if (!done) { res.writeHead(404); res.end(); }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.close();
  }
}

const base = { welcome_done: true, mission_id: "m1", team: { size: 2, joined: 1 }, machines_online: 1 };

test("serves the four pages, the flow bar module and its css with the right types", async () => {
  await withServer(flowState(base), async (url) => {
    for (const [p, type] of [
      ["welcome.html", "text/html"],
      ["mission-setup.html", "text/html"],
      ["team.html", "text/html"],
      ["operate.html", "text/html"],
      ["setup.html", "text/html"],
      ["index.html", "text/html"],
      ["flow-nav.mjs", "text/javascript"],
      ["flow-nav.css", "text/css"],
    ] as const) {
      const r = await fetch(`${url}/mission/static/${p}`);
      assert.equal(r.status, 200, p);
      assert.match(r.headers.get("content-type") ?? "", new RegExp(`^${type}`), p);
    }
    // Owner 26 Nov: the old first-run page always forwards into the new flow (here: set up, so Operation).
    const setup = await fetch(`${url}/mission/static/setup.html`, { redirect: "manual" });
    assert.equal(setup.status, 302);
    assert.equal(setup.headers.get("location"), "/mission/static/operate.html");
  });
});

test("/mission forwards by flow state", async () => {
  const cases: Array<[string, Partial<typeof base>, string | null]> = [
    ["no welcome", { welcome_done: false, mission_id: null, team: { size: 0, joined: 0 } }, "/mission/static/welcome.html"],
    ["welcome, no mission", { mission_id: null, team: { size: 0, joined: 0 } }, "/mission/static/mission-setup.html"],
    ["mission, no team", { team: { size: 2, joined: 0 } }, "/mission/static/team.html"],
    ["all done", {}, "/mission/static/operate.html"],
  ];
  for (const [name, patch, want] of cases) {
    await withServer(flowState({ ...base, ...patch }), async (url) => {
      const r = await fetch(`${url}/mission`, { redirect: "manual" });
      assert.equal(r.status, 302, name);
      const r2 = await fetch(`${url}${r.headers.get("location")}`, { redirect: "manual" });
      if (want) {
        assert.equal(r2.status, 302, name);
        assert.equal(r2.headers.get("location"), want, name);
      } else {
        assert.equal(r2.status, 200, name);
        assert.match(r2.headers.get("content-type") ?? "", /text\/html/);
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
  const flow = flowState({ ...base, welcome_done: false, mission_id: null, team: { size: 0, joined: 0 } });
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
