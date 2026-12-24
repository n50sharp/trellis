// R121: seedText includes the coverage report when SeedList.coverage is present, and works as before when absent.
import assert from "node:assert/strict";
import { test } from "node:test";
import { seedText, type SeedList } from "../../mission/src/learn/seed.ts";

const baseList: SeedList = {
  app: "Fake shop",
  origin: "http://shop.test:8080",
  taken_at: "2026-12-05T00:00:00Z",
  items: [
    { name: "List orders", kind: "read", evidence: [{ source: "tool", text: "list_orders (List orders)" }] },
    { name: "Check alerts", kind: "read", evidence: [{ source: "api", text: "/api/alerts (Check alerts)" }] },
    { name: "Delete order", kind: "change", evidence: [{ source: "tool", text: "delete_order (Delete order)" }] },
  ],
  notes: [],
  looked: { scripts: 1, tool_lists: 1 },
};

test("R121: seedText works as before when list.coverage is absent", () => {
  const txt = seedText(baseList);
  assert.match(txt, /shop\.test/);
  assert.match(txt, /List orders/);
  assert.match(txt, /Delete order/);
  assert.doesNotMatch(txt, /Coverage:/i);
});

test("R121: seedText includes the coverage report (covered, failed with why, not reached) when list.coverage is present", () => {
  const withCoverage: SeedList = {
    ...baseList,
    coverage: [
      { name: "List orders", kind: "read", status: "covered" },
      { name: "Check alerts", kind: "read", status: "failed", why: "alerts service unavailable" },
      { name: "Delete order", kind: "change", status: "not_reached", notReached: "refused by the guard" },
    ],
  } as SeedList;

  const txt = seedText(withCoverage);
  assert.match(txt, /List orders/);
  assert.match(txt, /covered/i);
  assert.match(txt, /Check alerts/);
  assert.match(txt, /alerts service unavailable/);
  assert.match(txt, /Delete order/);
  assert.match(txt, /refused by the guard/);
});
