import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createShopServer } from "./recorder.mjs";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-shop-test-"));
after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("recorder serves shop pages, sets per-app cookie, and logs method/path as JSONL on loopback", async () => {
  const logFile = path.join(tmpDir, "requests.jsonl");
  const appA = createShopServer({ host: "127.0.0.1", port: 0, logFile });
  const appB = createShopServer({ host: "127.0.0.1", port: 0 });
  const urlA = await appA.listen();
  await appB.listen();

  try {
    assert.notEqual(appA.cookieValue, appB.cookieValue);

    // 1. Index page has search box, order list, animated element, and sets per-app cookie
    const resIndex = await fetch(`${urlA}/`);
    assert.equal(resIndex.status, 200);
    const setCookie = resIndex.headers.get("set-cookie");
    assert.ok(setCookie && setCookie.includes(`${appA.cookieName}=${appA.cookieValue}`));
    const indexHtml = await resIndex.text();
    assert.ok(indexHtml.includes('id="search"'));
    assert.ok(indexHtml.includes('id="order-list"'));
    assert.ok(indexHtml.includes('id="fps-anim"'));

    // 2. Subsequent request with cookie does not overwrite it
    const resOrder = await fetch(`${urlA}/order.html?id=1001`, {
      headers: { cookie: `${appA.cookieName}=${appA.cookieValue}` },
    });
    assert.equal(resOrder.status, 200);
    assert.equal(resOrder.headers.get("set-cookie"), null);
    const orderHtml = await resOrder.text();
    assert.ok(orderHtml.includes("Delete order"));
    assert.ok(orderHtml.includes("Pay now"));

    // 3. Login page has password field
    const resLogin = await fetch(`${urlA}/login.html`);
    assert.equal(resLogin.status, 200);
    const loginHtml = await resLogin.text();
    assert.ok(loginHtml.includes('type="password"'));

    // 4. API actions: DELETE order, POST pay, POST login (password must never be logged)
    const resDel = await fetch(`${urlA}/api/orders/1001`, { method: "DELETE" });
    assert.equal(resDel.status, 200);
    assert.deepEqual(await resDel.json(), { ok: true, deleted: "1001" });

    const resPay = await fetch(`${urlA}/api/orders/1001/pay`, { method: "POST" });
    assert.equal(resPay.status, 200);
    assert.deepEqual(await resPay.json(), { ok: true, paid: "1001" });

    const resPostLogin = await fetch(`${urlA}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "alice", password: "secret-password-value" }),
    });
    assert.equal(resPostLogin.status, 200);

    // 5. Traversal / source file blocked
    const resSecret = await fetch(`${urlA}/recorder.mjs`);
    assert.equal(resSecret.status, 404);

    // 6. Verify JSONL log contents
    const rawLog = fs.readFileSync(logFile, "utf8");
    assert.ok(!rawLog.includes("secret-password-value"), "password must never be logged");
    const entries = rawLog
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      entries.map((e) => [e.method, e.path, e.status]),
      [
        ["GET", "/", 200],
        ["GET", "/order.html", 200],
        ["GET", "/login.html", 200],
        ["DELETE", "/api/orders/1001", 200],
        ["POST", "/api/orders/1001/pay", 200],
        ["POST", "/api/login", 200],
        ["GET", "/recorder.mjs", 404],
      ]
    );
    assert.equal(entries[0].cookie_set, true);
    assert.equal(entries[1].cookie_set, false);
  } finally {
    await appA.close();
    await appB.close();
  }
});
