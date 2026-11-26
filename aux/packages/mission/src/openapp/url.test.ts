import assert from "node:assert/strict";
import { test } from "node:test";
import { validateAppUrl } from "./url.ts";

test("accepts http/https addresses with a host", () => {
  for (const [raw, key] of [
    ["http://app.lan:3000/path?q=1", "app.lan:3000"],
    ["https://Host.Example.com/", "host.example.com:443"],
    ["http://10.0.0.7:8080", "10.0.0.7:8080"],
    ["http://[::1]:9000/x", "[::1]:9000"],
    ["  http://h:80/  ", "h:80"],
  ] as const) {
    const v = validateAppUrl(raw);
    assert.ok(v.ok, `${raw}: ${JSON.stringify(v)}`);
    if (v.ok) assert.equal(v.value.key, key);
  }
});

test("http://h and http://h:80 are one permit key", () => {
  const a = validateAppUrl("http://h/"), b = validateAppUrl("http://h:80/x");
  assert.ok(a.ok && b.ok && a.value.key === b.value.key);
});

test("rejects other schemes, credentials, missing host and junk", () => {
  for (const raw of [
    "file:///etc/passwd", "javascript:alert(1)", "data:text/html,<b>x</b>", "ftp://h/", "chrome://settings", "about:blank",
    "http://user:pw@h:80/", "http://user@h/", "http://", "http:///x", "h:8080/x", "localhost:3000", "just words", "",
    "http://a b/", 5, null, undefined, {},
  ]) {
    const v = validateAppUrl(raw);
    assert.equal(v.ok, false, `${String(raw)} must be rejected`);
    if (!v.ok) assert.ok(v.message.length > 0);
  }
});
