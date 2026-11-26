import assert from "node:assert/strict";
import { test } from "node:test";
import { applyNavItem, mountNavError, navErrorOf } from "./nav-error.mjs";
import { parseEmbed } from "./embed.mjs";

function stubDoc() {
  const make = (tag) => {
    const n = { tag, children: [], hidden: false, className: "", textContent: "", attrs: {}, handlers: {}, type: "" };
    n.setAttribute = (k, v) => { n.attrs[k] = v; };
    n.append = (...c) => n.children.push(...c);
    n.appendChild = (c) => n.children.push(c);
    n.addEventListener = (e, f) => { n.handlers[e] = f; };
    return n;
  };
  return { createElement: make };
}
const find = (n, cls) => (n.className.split(" ").includes(cls) ? n : n.children.map((c) => find(c, cls)).find(Boolean));

test("overlay items: nav_error sets the failure, nav_ok clears it, others leave it", () => {
  const err = applyNavItem(null, { item: "nav_error", code: "E_UNREACHABLE", message: "m could not reach h:1 (x)", url: "http://h:1/" });
  assert.deepEqual(err, { code: "E_UNREACHABLE", message: "m could not reach h:1 (x)", url: "http://h:1/" });
  assert.equal(applyNavItem(err, { item: "action" }), err);
  assert.equal(applyNavItem(err, { item: "nav_ok" }), null);
  assert.equal(applyNavItem(null, { item: "nav_error" }), null, "no message, no failure");
});

test("a failed pane (api row or embed URL) yields the overlay text; a good pane yields none", () => {
  assert.equal(navErrorOf({ pane_id: "p" }), null);
  assert.equal(navErrorOf({ nav_error: { message: "from api" } }).message, "from api");
  assert.equal(navErrorOf(undefined, "from url").message, "from url");
  assert.equal(parseEmbed("?pane=n%00p&embed=1&nav_error=node-1%20could%20not%20reach%20x%3A1").navError, "node-1 could not reach x:1");
  assert.equal("navError" in parseEmbed("?embed=1"), false);
});

test("the overlay shows the message as text with a Try again button; hide clears it", () => {
  const doc = stubDoc();
  const host = doc.createElement("div");
  let retried = 0;
  const o = mountNavError(doc, host, { onRetry: () => retried++ });
  const root = host.children[0];
  assert.equal(root.hidden, true);
  o.show({ message: "node-1 could not reach wiki.lan:3000 (the name does not resolve on that machine)" });
  assert.equal(root.hidden, false);
  assert.equal(root.attrs.role, "alert");
  assert.match(find(root, "nav-error-text").textContent, /could not reach wiki\.lan:3000/);
  const btn = find(root, "nav-error-retry");
  assert.equal(btn.textContent, "Try again");
  btn.handlers.click();
  assert.equal(retried, 1);
  o.hide();
  assert.equal(root.hidden, true);
});
