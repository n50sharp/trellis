// D97 (D96 review): the owner's Stop on the page (POST /mission/api/learn/<id>/stop) runs the skill's one test run; the Learn API data-call
// capture of that pane is held for the whole test run, so the test replay's own calls are not kept as the app's data calls.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { handleLearnHttp, LearnService, type ApiLearnService } from "./index.ts";
import { FixturePane, MemStore } from "./fixture.test-util.ts";

test("D97: the stop route holds the pane's data-call capture from before the test run until it is over", async () => {
  const log: string[] = [];
  const pane = new FixturePane();
  const panes = { view: pane.view.bind(pane), app: pane.app.bind(pane), exec: async (...a: Parameters<FixturePane["exec"]>) => (log.push(`exec:${a[1].kind}`), pane.exec(...a)) };
  const svc = new LearnService({ panes, store: new MemStore(), settleMs: 0, sleep: async () => {}, newId: () => "lr-1" });
  const api = { hold: (id: string) => (log.push(`hold:${id}`), () => void log.push("release")) } as unknown as ApiLearnService;
  const server = http.createServer((req, res) => void handleLearnHttp(svc, req, res, api).then((h) => h || res.end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/learn`;
    const s = await svc.start({ name: "open layers", pane_id: "p1" });
    await svc.events(s.id, [{ type: "down", x: 30, y: 30, button: "left", clicks: 1 }]);
    pane.clickAt(30, 30); // the owner's hand did it
    pane.menuOpen = false;
    const r = await fetch(`${base}/${s.id}/stop`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ save: true }) });
    const body = (await r.json()) as { skill?: { test?: { status: string } } };
    assert.equal(r.status, 200);
    assert.ok(body.skill?.test, "the skill was test-run");
    assert.equal(log[0], "hold:p1", `the capture is held before the test run starts (${log.join(" ")})`);
    assert.ok(log.some((l) => l.startsWith("exec:")), "the test run did something in the app");
    assert.equal(log[log.length - 1], "release", "and let go when it is over");
    // no test run was asked for: nothing to hold
    log.length = 0;
    const s2 = await svc.start({ name: "open layers again", pane_id: "p1" });
    await svc.events(s2.id, [{ type: "down", x: 30, y: 30, button: "left", clicks: 1 }]);
    await fetch(`${base}/${s2.id}/stop`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ save: true, test: false }) });
    assert.deepEqual(log.filter((l) => l.startsWith("hold") || l === "release"), []);
  } finally {
    server.close();
  }
});
