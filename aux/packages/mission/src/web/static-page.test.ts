// Static page & web asset tests for /mission/.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import "../../static/startup.test.mjs";
import "../../static/static-css.test.mjs";

import { createMissionHandler } from "./index.ts";

test("R113a: legacy /mission/ and setup.html redirect even without welcome, and deleted assets return 404", async () => {
  const missionHandler = createMissionHandler({ service: null });
  const server = http.createServer((req, res) => {
    void missionHandler.handle(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    for (const oldPath of ["/mission/", "/mission/index.html", "/mission/static/index.html", "/mission/static/setup.html"]) {
      const res = await fetch(`${baseUrl}${oldPath}`, { redirect: "manual" });
      assert.equal(res.status, 302, oldPath);
      assert.equal(res.headers.get("location"), "/mission/static/operate.html", oldPath);
    }
    for (const gone of ["mission.mjs", "mission.css", "board.mjs", "plan-steps.mjs", "setup.css"]) {
      const res = await fetch(`${baseUrl}/mission/static/${gone}`);
      assert.equal(res.status, 404, gone);
    }
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("R56: GET /mission/static/img/startup.jpg, startup.mjs, and startup.css are served with right content types", async () => {
  const missionHandler = createMissionHandler({ service: null });
  const server = http.createServer((req, res) => {
    void missionHandler.handle(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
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
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("R70/D35: GET /mission/static/start-bar.css is served as CSS and operate.html links it", async () => {
  const missionHandler = createMissionHandler({ service: null });
  const server = http.createServer((req, res) => {
    void missionHandler.handle(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const cssRes = await fetch(`${baseUrl}/mission/static/start-bar.css`);
    assert.equal(cssRes.status, 200);
    assert.equal(cssRes.headers.get("content-type"), "text/css; charset=utf-8");
    assert.match(await cssRes.text(), /\.start-bar/);
    const htmlRes = await fetch(`${baseUrl}/mission/static/operate.html`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /href="\.\/start-bar\.css"/);
    assert.match(html, /id="start-mission-btn"/);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
