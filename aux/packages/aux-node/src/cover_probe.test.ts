// R154: the page-side hit test is real source (it must parse), and its answer is read safely.
import assert from "node:assert/strict";
import { test } from "node:test";
import { COVER_PROBE_FN, coverProbe, parseCover } from "./cover_probe.ts";

test("R154: the page-side probe is a function that parses", () => {
  const f = new Function(`return (${COVER_PROBE_FN});`)();
  assert.equal(typeof f, "function");
});

test("R154: parseCover keeps a good answer and drops a bad one", () => {
  assert.equal(parseCover(null), null);
  assert.equal(parseCover({ words: "x" }), null);
  const c = parseCover({ by: "card", words: "Welcome", text: "Welcome tour", alert: true, controls: [{ name: "Close", x: 1, y: 2 }, { name: 5, x: 1, y: 2 }, { name: "Bad", x: "a", y: 2 }], names: ["Close", 7] });
  assert.deepEqual(c, { by: "card", words: "Welcome", text: "Welcome tour", alert: true, controls: [{ name: "Close", x: 1, y: 2 }], names: ["Close"] });
});

test("R154: coverProbe asks the page at the target's point and says null when the page throws or cannot tell", async () => {
  const seen: string[] = [];
  const ok = await coverProbe({ send: async (m, p) => { seen.push(`${m} ${String(p?.expression).slice(-24)}`); return { result: { value: { by: "b", words: "w", text: "t", controls: [] } } }; } }, { x: 10.4, y: 20.6, name: "Live flights" });
  assert.equal(ok?.words, "w");
  assert.match(seen[0]!, /Runtime\.evaluate .*10, 21, "Live flights"\)$/);
  assert.equal(await coverProbe({ send: async () => { throw new Error("gone"); } }, { x: 1, y: 1, name: "a" }), null);
  assert.equal(await coverProbe({ send: async () => ({ exceptionDetails: {} }) }, { x: 1, y: 1, name: "a" }), null);
  assert.equal(await coverProbe({ send: async () => ({ result: { value: null } }) }, { x: 1, y: 1, name: "a" }), null);
});
