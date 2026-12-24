// R154: the page-side hit test is real source (it must parse), and its answer is read safely.
import assert from "node:assert/strict";
import { test } from "node:test";
import { COVER_PROBE_FN, coverProbe, pageCover, PAGE_COVER_FN, parseCover } from "./cover_probe.ts";

test("R154: the page-side probe is a function that parses", () => {
  assert.equal(typeof new Function(`return (${COVER_PROBE_FN});`)(), "function");
  assert.equal(typeof new Function(`return (${PAGE_COVER_FN});`)(), "function");
});

test("R154: parseCover keeps a good answer and drops a bad one", () => {
  assert.equal(parseCover(null), null);
  assert.equal(parseCover({ words: "x" }), null);
  const c = parseCover({ by: "card", words: "Welcome", text: "Welcome tour", alert: true, controls: [{ name: "Close", x: 1, y: 2 }, { name: 5, x: 1, y: 2 }, { name: "Bad", x: "a", y: 2 }], names: ["Close", 7] });
  assert.deepEqual(c, { by: "card", words: "Welcome", text: "Welcome tour", alert: true, controls: [{ name: "Close", x: 1, y: 2 }], names: ["Close"] });
});

test("R154: coverProbe resolves the target's node and calls the probe on it (never a text name); no node means no cover", async () => {
  const seen: Array<{ m: string; p: Record<string, unknown> | undefined }> = [];
  const send = async (m: string, p?: Record<string, unknown>) => {
    seen.push({ m, p });
    if (m === "DOM.resolveNode") return { object: { objectId: "obj-7" } };
    return { result: { value: { by: "b", words: "w", text: "t", controls: [] } } };
  };
  const ok = await coverProbe({ send }, { x: 10.4, y: 20.6 }, 77);
  assert.equal(ok?.words, "w");
  assert.deepEqual(seen.map((s) => s.m), ["DOM.resolveNode", "Runtime.callFunctionOn"]);
  assert.deepEqual(seen[0]!.p, { backendNodeId: 77 });
  assert.equal(seen[1]!.p?.objectId, "obj-7");
  assert.deepEqual(seen[1]!.p?.arguments, [{ value: 10 }, { value: 21 }]);
  assert.equal(seen[1]!.p?.functionDeclaration, COVER_PROBE_FN);
  seen.length = 0;
  assert.equal(await coverProbe({ send }, { x: 1, y: 1 }, undefined), null);
  assert.equal(seen.length, 0, "nothing is asked of the page without the target's node");
  assert.equal(await coverProbe({ send: async () => { throw new Error("gone"); } }, { x: 1, y: 1 }, 5), null);
  assert.equal(await coverProbe({ send: async (m) => (m === "DOM.resolveNode" ? {} : { result: { value: {} } }) }, { x: 1, y: 1 }, 5), null);
  assert.equal(await coverProbe({ send: async (m) => (m === "DOM.resolveNode" ? { object: { objectId: "o" } } : { exceptionDetails: {} }) }, { x: 1, y: 1 }, 5), null);
  assert.equal(await coverProbe({ send: async (m) => (m === "DOM.resolveNode" ? { object: { objectId: "o" } } : { result: { value: null } }) }, { x: 1, y: 1 }, 5), null);
});

test("R154: pageCover asks the page with no target and reads the answer safely", async () => {
  assert.equal((await pageCover({ send: async () => ({ result: { value: { words: "Tips", text: "", controls: [] } } }) }))?.words, "Tips");
  assert.equal(await pageCover({ send: async () => { throw new Error("x"); } }), null);
  assert.equal(await pageCover({ send: async () => ({ result: { value: null } }) }), null);
});
