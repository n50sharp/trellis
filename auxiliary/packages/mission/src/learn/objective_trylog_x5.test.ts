import assert from "node:assert/strict";
import { test } from "node:test";
import { FeatureList, type ExploreView } from "./explore.ts";
import { exploreObjectives, type ExploreTry, type ObjectiveSurface } from "./objective.ts";
import type { SeedItem, SeedList } from "./seed.ts";

const ORIGIN = "http://app.test";
const SECRET_URL = `${ORIGIN}/secret-path?token=supersecret123`;
const T0 = Date.parse("2026-12-11T04:00:00Z");

test("v1.1.2 X5: exploreObjectives calls onTry once per try (click ok, address left_alone, time-out) without leaking page text, typed values, or URL path/query", async () => {
  const limitMs = 60_000;
  let clock = T0;
  let ordersOpen = false;

  const view = (): ExploreView => ({
    url: SECRET_URL,
    title: "Trylog App",
    viewport: { w: 1280, h: 720 },
    text: "PRIVATE_PAGE_TEXT SECRET_TYPED_VAL",
    refs: ordersOpen
      ? [
          { ref: "e1", role: "button", name: "Orders" },
          { ref: "e2", role: "heading", name: "Order list" },
        ]
      : [{ ref: "e1", role: "button", name: "Orders" }],
  });

  const surface: ObjectiveSurface = {
    look: async () => view(),
    act: async (req) => {
      clock += 100;
      if (req["kind"] === "navigate") {
        ordersOpen = false;
        return { ok: true };
      }
      if (req["kind"] === "click" && String(req["text"] ?? "") === "Orders") {
        ordersOpen = true;
        clock += limitMs + 1000;
        return { ok: true };
      }
      return { ok: false, summary: "not found" };
    },
    save: async (name) => name,
    drop: async () => undefined,
  };

  const items: SeedItem[] = [
    { name: 'The "layer" setting in the address', kind: "read", evidence: [{ source: "address", text: "layer (direct)" }] },
    { name: "List orders", kind: "read", evidence: [{ source: "dom", text: "Orders" }] },
    { name: "Show help info", kind: "read", evidence: [{ source: "dom", text: "Help" }] },
  ];

  const seed: SeedList = {
    app: "Trylog App",
    origin: ORIGIN,
    taken_at: new Date(T0).toISOString(),
    notes: [],
    looked: { scripts: 0, tool_lists: 0 },
    items,
  };

  const features = new FeatureList(ORIGIN);
  features.add(await surface.look());

  const tries: ExploreTry[] = [];
  await exploreObjectives({
    seed,
    features,
    surface,
    limitMs,
    now: () => clock,
    readyGapMs: 0,
    onTry: (t) => tries.push(t),
  });

  assert.equal(tries.length, 3, JSON.stringify(tries));

  for (const t of tries) {
    assert.equal(typeof t.item, "string");
    assert.equal(typeof t.outcome, "string");
    assert.equal(typeof t.presses, "number");
    assert.ok(typeof t.ms === "number" && t.ms >= 0, JSON.stringify(t));
  }

  const clickOk = tries.find((t) => t.way === "click" && t.outcome === "covered");
  assert.ok(clickOk, `missing click covered try: ${JSON.stringify(tries)}`);
  assert.ok(clickOk.presses >= 1);

  const addrLeftAlone = tries.find((t) => t.way === "address" && t.outcome === "left_alone");
  assert.ok(addrLeftAlone, `missing address left_alone try: ${JSON.stringify(tries)}`);
  assert.equal(addrLeftAlone.presses, 0);

  const timedOut = tries.find((t) => t.outcome === "not_reached");
  assert.ok(timedOut, `missing not_reached time-out try: ${JSON.stringify(tries)}`);
  assert.equal(timedOut.presses, 0);

  const serialized = JSON.stringify(tries);
  assert.equal(serialized.includes("secret-path"), false);
  assert.equal(serialized.includes("supersecret123"), false);
  assert.equal(serialized.includes("PRIVATE_PAGE_TEXT"), false);
  assert.equal(serialized.includes("SECRET_TYPED_VAL"), false);
});
