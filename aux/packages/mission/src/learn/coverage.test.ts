// R121: exploring ends with a coverage report (covered, failed with why, not reached).
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyTestRunsToCoverage, formatCoverageReport } from "./coverage.ts";
import { agentEvents, FeatureList, type ExploreView } from "./explore.ts";
import { MemStore } from "./fixture.test-util.ts";
import { LearnService } from "./index.ts";
import { exploreObjectives, type ObjectiveSurface } from "./objective.ts";
import type { SeedItem, SeedList } from "./seed.ts";
import type { ExecAction, ExecResult, LearnPanePort, PaneRef, PaneView } from "./types.ts";

const settle = { settleMs: 0, sleep: async () => {} };
const ORIGIN = "http://shop.test:8080";

interface El {
  ref: string;
  role: string;
  name: string;
  y: number;
}

/** A small fake app with one working read, one broken read, and a guarded change button. */
class FakeApp implements LearnPanePort {
  url = `${ORIGIN}/app`;
  ordersOpen = false;
  private els(): El[] {
    const out: El[] = [
      { ref: "e1", role: "button", name: "Orders", y: 20 },
      { ref: "e2", role: "button", name: "Alerts", y: 60 },
      { ref: "e3", role: "button", name: "Delete account", y: 100 },
      { ref: "e4", role: "button", name: "Invoices", y: 140 },
    ];
    if (this.ordersOpen) out.push({ ref: "e5", role: "heading", name: "Order list", y: 180 });
    return out;
  }
  async view(): Promise<PaneView> {
    const refs: PaneRef[] = this.els().map((e) => ({ ref: e.ref, role: e.role, name: e.name, box: { x: 20, y: e.y, w: 120, h: 30 } }));
    return { url: this.url, title: "Fake shop", viewport: { w: 1280, h: 720 }, refs };
  }
  app(paneId: string): { name: string; origin: string } | null {
    return paneId === "p1" ? { name: "Fake shop", origin: ORIGIN } : null;
  }
  async exec(_paneId: string, a: ExecAction): Promise<ExecResult> {
    if (a.kind === "navigate") {
      this.url = a.url;
      this.ordersOpen = false;
      return { ok: true };
    }
    if (a.kind !== "click") return { ok: true };
    const el = a.ref ? this.els().find((e) => e.ref === a.ref) : a.text ? this.els().find((e) => e.name === a.text) : undefined;
    if (!el) return { ok: false, error: "not found" };
    if (el.name === "Orders") {
      this.ordersOpen = true;
      return { ok: true };
    }
    if (el.name === "Alerts") return { ok: false, error: "alerts service unavailable" };
    if (el.name === "Delete account") return { ok: false, error: "refused by the guard" };
    return { ok: true };
  }
}

function makeSeed(items: SeedItem[]): SeedList {
  return {
    app: ORIGIN,
    origin: ORIGIN,
    taken_at: "2026-12-05T00:00:00Z",
    items,
    notes: [],
    looked: { scripts: 1, tool_lists: 1 },
  };
}

test("R121: exploreObjectives records coverage for covered, failed, and not_reached seed items, and formatCoverageReport formats plain lines with reads before changes", async () => {
  const app = new FakeApp();
  const store = new MemStore();
  const svc = new LearnService({ panes: app, store, ...settle, newId: () => "lr-cov" });
  const session = await svc.start({ name: "Fake shop", pane_id: "p1" });
  const sid = session.id;
  const look = async (): Promise<ExploreView> => (await app.view()) as ExploreView;

  let nowCalls = 0;
  const now = (): number => (++nowCalls >= 7 ? 5_000 : 0);

  const surface: ObjectiveSurface = {
    look,
    act: async (req) => {
      const view = await look();
      await svc.events(sid, agentEvents(req, view));
      const r = await app.exec("p1", req as unknown as ExecAction);
      return { ok: r.ok, ...(r.ok ? {} : { summary: r.error }) };
    },
    save: async (name, goal) => {
      const r = await svc.cut(sid, name, goal);
      return { name: r.skill.name, updated: r.updated === true };
    },
    drop: async () => svc.drop(sid),
    tool: async (item) => {
      if (item.name === "Get forecast") return { why: "needs a key" };
      if (item.name === "Delete account") return { why: "refused by the guard" };
      return undefined;
    },
    read: async (item) => {
      if (item.name === "Check alerts") return { data: {} };
      return undefined;
    },
  };

  const features = new FeatureList(ORIGIN);
  features.add(await look());

  const items: SeedItem[] = [
    { name: "Delete account", kind: "change", evidence: [{ source: "tool", text: "delete_account (Delete an account)" }], tool: { via: "mcp", endpoint: "/mcp", name: "delete_account", params: [] } },
    { name: "List orders", kind: "read", evidence: [{ source: "tool", text: "list_orders (List orders)" }] },
    { name: "Check alerts", kind: "read", evidence: [{ source: "api", text: "/api/alerts (Check alerts)" }] },
    { name: "Get forecast", kind: "read", evidence: [{ source: "tool", text: "get_forecast (Get forecast)" }], tool: { via: "mcp", endpoint: "/mcp", name: "get_forecast", params: [] } },
    { name: "Show order details", kind: "read", evidence: [{ source: "route", text: "/orders/:id (Show order details)" }] },
    { name: "List invoices", kind: "read", evidence: [{ source: "tool", text: "list_invoices (List invoices)" }] },
  ];

  const out = await exploreObjectives({ readyGapMs: 0,
    seed: makeSeed(items),
    features,
    surface,
    limitMs: 1_000,
    now,
  });

  assert.ok(Array.isArray(out.coverage), "exploreObjectives returns coverage");
  assert.equal(out.coverage.length, items.length, "one coverage entry per seed item");

  const byName = new Map(out.coverage.map((c) => [c.name, c]));

  // Covered read
  const orders = byName.get("List orders");
  assert.equal(orders?.status, "covered", JSON.stringify(orders));

  // Failed read with reason
  const alerts = byName.get("Check alerts");
  assert.equal(alerts?.status, "failed");
  assert.ok(alerts?.why && alerts.why.trim().length > 0, "failed entry has a why reason");

  // Not reached: refused by the guard (change)
  const del = byName.get("Delete account");
  assert.equal(del?.status, "not_reached");
  assert.match(del?.notReached ?? del?.why ?? "", /guard|approval/i);

  // Not reached: needs a key
  const forecast = byName.get("Get forecast");
  assert.equal(forecast?.status, "not_reached");
  assert.match(forecast?.notReached ?? forecast?.why ?? "", /key/i);

  // Not reached: needs a selection (not on main screen)
  const details = byName.get("Show order details");
  assert.equal(details?.status, "not_reached");
  assert.match(details?.notReached ?? details?.why ?? "", /selection|control|screen/i);

  // Not reached: time ran out
  const invoices = byName.get("List invoices");
  assert.equal(invoices?.status, "not_reached");
  assert.match(invoices?.notReached ?? invoices?.why ?? "", /time/i);

  // formatCoverageReport: plain-word lines, one line each, most useful first (reads before changes)
  const report = formatCoverageReport(out.coverage, items);
  assert.ok(report.length > 0, "formatCoverageReport returns non-empty report");
  assert.match(report, /List orders/);
  assert.match(report, /Check alerts/);
  assert.match(report, /Delete account/);
  assert.match(report, /Get forecast/);
  assert.match(report, /Show order details/);
  assert.match(report, /List invoices/);

  const lines = report.split("\n").filter((l) => l.trim().length > 0);
  const readIdx = lines.findIndex((l) => l.includes("List orders"));
  const changeIdx = lines.findIndex((l) => l.includes("Delete account"));
  assert.ok(readIdx >= 0 && changeIdx >= 0 && readIdx < changeIdx, "reads appear before changes");
});

test("R121 review: a saved skill whose test run never happened is reported as saved, not tested yet, not as covered", () => {
  const cov = applyTestRunsToCoverage(
    [{ name: "Show the weather layer", skillName: "Show the weather layer", kind: "read", status: "covered" }],
    [{ title: "App: Show the weather layer", status: "untested", words: "untested: the time was up" }] as never,
  );
  assert.equal(cov[0]!.untested, true);
  const text = formatCoverageReport(cov);
  assert.match(text, /Show the weather layer — saved, not tested yet: the time was up/);
  assert.doesNotMatch(text, /— covered/);
});
