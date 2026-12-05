// D108e: the bench keeps the app's saved settings as they were before exploring and puts them back before each test run.
import assert from "node:assert/strict";
import { test } from "node:test";
import { clearSiteStorage, readSiteStorage, resetSiteStorage, storageChanges, writeSiteStorage } from "../explore-lib.mjs";

/** A fake page session: local/session storage as plain maps, cookies as a list; Runtime.evaluate really runs the bench's own expression. */
function fakePage(init = {}) {
  const mk = (o) => {
    const m = new Map(Object.entries(o));
    return { clear: () => m.clear(), setItem: (k, v) => void m.set(k, String(v)), get map() { return m; } };
  };
  const ls = mk(init.local ?? {});
  const ss = mk(init.session ?? {});
  let cookies = [...(init.cookies ?? [])];
  const calls = [];
  const view = (st) => new Proxy({}, { ownKeys: () => [...st.map.keys()], getOwnPropertyDescriptor: (_t, k) => (st.map.has(k) ? { enumerable: true, configurable: true, value: st.map.get(k) } : undefined), get: (_t, k) => (k === "clear" ? st.clear : k === "setItem" ? st.setItem : st.map.get(k)) });
  const cdp = {
    calls,
    ls,
    get cookies() { return cookies; },
    async send(method, params) {
      calls.push(method);
      if (method === "Runtime.evaluate") return { result: { value: new Function("localStorage", "sessionStorage", `return eval(${JSON.stringify(params.expression)})`)(view(ls), view(ss)) } };
      if (method === "Network.getCookies") return { cookies };
      if (method === "Network.setCookies") { cookies = [...cookies, ...params.cookies]; return {}; }
      if (method === "Network.clearBrowserCookies") { cookies = []; return {}; }
      if (method === "Storage.clearDataForOrigin") return {};
      throw new Error(`unexpected ${method}`);
    },
  };
  return cdp;
}

const ORIGIN = "http://app.test:8080";

test("D108e: the app's saved settings are copied, cleared, and written back as they were", async () => {
  const page = fakePage({ local: { language: "en", theme: "light" }, session: { tab: "map" }, cookies: [{ name: "sid", value: "1", domain: "app.test", path: "/", secure: false, httpOnly: true, expires: -1 }] });
  const copy = await readSiteStorage(page, ORIGIN);
  assert.deepEqual(copy.local, { language: "en", theme: "light" });
  assert.deepEqual(copy.session, { tab: "map" });
  assert.equal(copy.cookies.length, 1);
  await clearSiteStorage(page, ORIGIN);
  assert.deepEqual((await readSiteStorage(page, ORIGIN)).local, {}, "the explore pass starts from nothing saved");
  assert.equal(page.cookies.length, 0);
  // exploring saves a German language
  await page.send("Runtime.evaluate", { expression: "localStorage.setItem('language', 'de')" });
  const after = await readSiteStorage(page, ORIGIN);
  assert.deepEqual(storageChanges({ local: {}, session: {}, cookies: [] }, after), ["local storage: language"]);
  // each test run starts from the copy
  await resetSiteStorage(page, ORIGIN, copy);
  const back = await readSiteStorage(page, ORIGIN);
  assert.deepEqual(back.local, copy.local);
  assert.deepEqual(back.session, copy.session);
  assert.deepEqual(storageChanges(copy, back), [], "nothing differs from before exploring");
});

test("D108e: changes are named by key and area, never by value; a cookie that appeared or went is named too", () => {
  const a = { local: { a: "1", b: "2" }, session: {}, cookies: [{ name: "sid", domain: "x", value: "1" }] };
  const b = { local: { a: "1", b: "secret-token", c: "3" }, session: { s: "1" }, cookies: [] };
  const out = storageChanges(a, b);
  assert.deepEqual(out.sort(), ["cookie: sid", "local storage: b", "local storage: c", "session storage: s"]);
  assert.ok(!out.join(" ").includes("secret-token"));
});

test("D108e: a page that cannot be read has saved nothing we can read, and writing a copy never throws on missing cookies", async () => {
  const page = { send: async (m) => { if (m === "Runtime.evaluate") return { result: {} }; throw new Error("no"); } };
  const c = await readSiteStorage(page, ORIGIN);
  assert.deepEqual(c, { local: {}, session: {}, cookies: [] });
  await assert.doesNotReject(writeSiteStorage({ send: async () => ({}) }, { local: { a: "1" } }));
});
