// D93 (Kheira v1.0.4), live on effibit01 4 Dec: (a) the agent's own app_learn stop during a Kheira explore answered an internal error (the node's
// answer had no endpoints/session, the tool read r.endpoints.slice) and nothing was logged; (b) "explore https://example.com" explored the
// attached God's Eye View tab. Through the real wiring: wireLearn + nodeExploreSession + createExploreChat + the real app_learn tool.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createExploreChat, type ExplorePaneRow } from "../../mission/src/assist/explore_chat.ts";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { RefStore, renderSnapshot, type SnapshotElementInput } from "../../pane/src/driver/snapshot.ts";
import { Registry } from "../../tools/src/registry.ts";
import { appLearnTools, type AppLearnHost } from "../../tools/src/app_learn.ts";
import { makeCtx, rmrf, tempDir, text } from "../../tools/src/testutil.ts";
import { agentLearn, createLearnWiring, nodeExploreSession, type LearnPaneController } from "./wire_learn.ts";

// D108j: exploring reads and puts back the site's saved state through the page session; this fake site has saved nothing
const savedNothing = async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
  if (method === "Network.getAllCookies") return { cookies: [] };
  const e = String(params?.["expression"] ?? "");
  return method === "Runtime.evaluate" ? { result: { value: e.includes("JSON.stringify") ? '{"local":[],"session":[]}' : true } } : {};
};

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface Site {
  id: string;
  app: string;
  title: string;
  names: string[];
}

function fakeShell(sites: Record<string, Site>) {
  const open = new Set<string>(["p1"]);
  const acts: Array<{ pane: string; req: Record<string, unknown> }> = [];
  const opened: Array<Record<string, unknown>> = [];
  const panes = new Map<string, ReturnType<typeof makePane>>();
  function makePane(site: Site) {
    const scope = { paneId: site.id, leaseId: "l1", frameId: "main", documentGeneration: 1 };
    const store = new RefStore();
    let pressedName: string | undefined;
    const nodes: SnapshotElementInput[] = site.names.map((n, i) => ({ backendDOMNodeId: i + 1, role: "button", name: n, box: { x: 10 + i * 70, y: 10, w: 60, h: 30 } }));
    const actor = {
      driver: {
        snapshot: async () => {
          // R115: a press has to show something new or exploring keeps no skill for it
          const shown: SnapshotElementInput[] = pressedName ? [...nodes, { backendDOMNodeId: 90, role: "heading", name: `${pressedName} details`, box: { x: 10, y: 80, w: 100, h: 30 } }] : nodes;
          const minted = store.replace(scope, shown);
          if (!minted.ok) throw new Error("no refs");
          return renderSnapshot({ url: `${site.app}/`, title: site.title, viewport: { w: 1280, h: 720 }, nodes: shown, headings: [], text: "" }, minted.refs, scope);
        },
      },
      act: async (req: unknown): Promise<{ ok: boolean; result?: string; summary: string }> => {
        acts.push({ pane: site.id, req: req as Record<string, unknown> });
        const rq = req as { kind?: string; text?: string; ref?: string };
        if (rq.kind === "navigate") pressedName = undefined;
        if (rq.kind === "click") pressedName = rq.text ?? (rq.ref ? nodes[Number(rq.ref.slice(1)) - 1]?.name : undefined);
        return { ok: true, result: "ok", summary: "done" };
      },
    };
    return { app: site.app, actor, page: { send: savedNothing, on: (): (() => void) => () => undefined } };
  }
  panes.set("p1", makePane(sites["p1"]!));
  const rows = (): Array<{ pane_id: string; title?: string; app?: string; url?: string; agent_id?: string; source?: string; in_canvas?: string }> =>
    [...open].map((id) => ({ pane_id: id, title: sites[id]!.title, app: sites[id]!.app, url: `${sites[id]!.app}/`, agent_id: "coder", source: "owner_open_app", in_canvas: id === "p1" ? "main" : "none" }));
  const ctl: LearnPaneController = {
    list: (agent) => (agent && agent !== "coder" ? [] : rows()),
    get: (id) => panes.get(id),
    open: async (params) => {
      opened.push(params);
      const url = String(params["url"]);
      const site = Object.values(sites).find((s) => url.startsWith(s.app) && s.id !== "p1");
      if (!site) throw Object.assign(new Error(`${url} did not answer`), { code: "E_UNREACHABLE" });
      open.add(site.id);
      panes.set(site.id, makePane(site));
      return { pane: { pane_id: site.id, title: site.title } };
    },
  };
  return { ctl, acts, opened };
}

const SITES: Record<string, Site> = {
  p1: { id: "p1", app: "http://127.0.0.1:42003", title: "God's Eye View", names: ["Flights", "Vessels"] },
  p2: { id: "p2", app: "https://example.com", title: "Example Domain", names: ["More information"] },
};

function setup(log: string[] = []) {
  delete process.env["TRELLIS_SHARED_SKILLS_DIR"];
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "learn-d93-"));
  const shell = fakeShell(SITES);
  const approvals = createRunApprovals();
  const w = createLearnWiring({
    controller: shell.ctl,
    downloadWaitMs: 5,
    stateDir: state,
    append: async () => {},
    settleMs: 0,
    approvals,
    mode: () => "advisor",
    machine: () => "effibit01",
    closePollMs: 20,
    log: (line) => void log.push(line),
  })!;
  assert.ok(w);
  const port = nodeExploreSession()!;
  assert.ok(port);
  // the agent's real app_learn tool, over the node's own agent entry (what the core's pane.act carries)
  const host: AppLearnHost = {
    start: async () => {
      throw new Error("Kheira starts it");
    },
    save: async (p) => (await agentLearn({ action: "stop", agent_id: p.agentId, pane_id: p.pane_id ?? "*", app_name: `wl1:${JSON.stringify({ keep: true, skill: p.skill_name })}` })) as never,
    stop: async (p) => (await agentLearn({ action: "stop", agent_id: p.agentId, pane_id: p.pane_id ?? "*", ...(p.skill_name ? { app_name: `wl1:${JSON.stringify({ skill: p.skill_name })}` } : {}) })) as never,
    status: async (p) => (await agentLearn({ action: "status", agent_id: p.agentId, pane_id: p.pane_id ?? "*" })) as never,
  };
  const reg = new Registry();
  for (const t of appLearnTools(() => host)) reg.register(t);
  const ws = tempDir();
  const ctx = makeCtx(ws);
  const tool = (a: unknown, agentId = "missioner") => reg.runTool("app_learn", a, { ...ctx, agentId, toolCallId: "tc-1" });
  const approveWhen = async (match: RegExp): Promise<string> => {
    for (let i = 0; i < 200 && approvals.pending().length < 1; i++) await tick();
    const card = approvals.pending()[0]!;
    assert.match(card.what, match);
    assert.ok(approvals.decide(card.id, "approve", "owner"));
    return card.what;
  };
  return { shell, w, port, approvals, tool, approveWhen, done: () => (w.close(), rmrf(ws)) };
}

test("D93a: the agent's own app_learn stop during a Kheira explore succeeds (no internal error), ends looking, and the sweep then saves skills", async () => {
  const t = setup();
  try {
    const started = t.port.start({ pane_id: "p1", minutes: 4, agent: "missioner" });
    await t.approveWhen(/God's Eye View/);
    const st = await started;
    await agentLearn({ action: "start", agent_id: "missioner", pane_id: "p1", app_name: `wl1:${JSON.stringify({ explore: true })}` }); // the agent's own start: gets the running one
    assert.equal((await t.shell.ctl.get("p1")!.actor.act({ kind: "click", ref: "e1" })).ok, true);
    const r = await t.tool({ action: "stop", skill_name: "Look at flights" });
    assert.ok(!r.isError, text(r));
    assert.match(text(r), /Kheira now goes through every clickable feature/);
    assert.match(text(r), /Look at flights/);
    // not ended: the session stays for the sweep
    assert.equal(t.port.status(st.session_id).active, false);
    const swept = await t.port.sweep!(st.session_id, 60_000);
    // R141: an objective whose steps are those of the agent's own "Look at flights" updates it (no second copy) instead of adding one
    assert.ok(swept.saved.length + (swept.updated?.length ?? 0) >= 2, swept.message);
    const end = await t.port.finish(st.session_id);
    assert.ok(end.saved.length >= 2, JSON.stringify(end.saved.map((s) => s.title)));
    // a stop with no name and a second stop are ok too
    const again = await t.tool({ action: "stop" });
    assert.ok(again.isError !== true || !/internal/i.test(text(again)), text(again));
  } finally {
    t.done();
  }
});

test("D93a: a plain stop (no skill name) of a Kheira explore also answers ok", async () => {
  const t = setup();
  try {
    const started = t.port.start({ pane_id: "p1", minutes: 4, agent: "missioner" });
    await t.approveWhen(/God's Eye View/);
    await started;
    const r = await t.tool({ action: "stop" });
    assert.ok(!r.isError, text(r));
    assert.match(text(r), /Kheira now goes through/);
  } finally {
    t.done();
  }
});

test("D93a: an error in the agent's learn call is written to the aux log with its cause (and still reaches the agent)", async () => {
  const log: string[] = [];
  const t = setup(log);
  try {
    await assert.rejects(agentLearn({ action: "stop", agent_id: "missioner", pane_id: "p9" }), /no open pane p9/);
    assert.ok(log.some((l) => /app_learn stop/.test(l) && /no open pane p9/.test(l)), log.join("\n"));
  } finally {
    t.done();
  }
});

test("D93b: through the chat, 'explore https://example.com' opens a NEW example.com pane, the approval names it, and the agent's stop mid-explore returns ok and the sweep saves skills", async () => {
  const t = setup();
  try {
    const stops: string[] = [];
    const ask = createExploreChat({
      session: t.port,
      turn: async () => {
        // the agent looks around its pane, saves one path, then stops (as its prompt tells it)
        const r = await t.tool({ action: "stop", skill_name: "Read the page" });
        stops.push(`${r.isError ? "ERR " : ""}${text(r)}`);
        return { text: "mapped it" };
      },
    });
    const running = ask({ text: "explore https://example.com for 2 minutes", session_id: "c1", addonPane: "p1", agent: "missioner" });
    const card = await t.approveWhen(/Example Domain/);
    assert.doesNotMatch(card, /God's Eye View/);
    assert.match(card, /up to 2 minutes/);
    const said = (await running)!;
    assert.deepEqual(t.shell.opened.map((p) => p["url"]), ["https://example.com/"]);
    assert.equal((t.shell.opened[0]!["stamp"] as Record<string, unknown>)["source"], "owner_open_app", "opened as the owner's Open app");
    // D108d: an agent that stops at once is asked again while the given time is not used up, so it may stop more than once
    assert.ok(stops.length >= 1, "the agent was asked at least once");
    for (const st of stops) assert.ok(!st.startsWith("ERR"), st);
    // the sweep pressed the new page's feature, not the attached tab's
    assert.ok(t.shell.acts.some((a) => a.pane === "p2" && a.req["kind"] === "click"), JSON.stringify(t.shell.acts));
    assert.ok(!t.shell.acts.some((a) => a.pane === "p1"), "the attached God's Eye View tab was not touched");
    assert.match(said, /Exploring Example Domain is finished/);
    assert.match(said, /More information/);
    assert.doesNotMatch(said, /God's Eye View/);
  } finally {
    t.done();
  }
});

test("D93b: 'explore' without an address still explores the attached pane and its approval names that app", async () => {
  const t = setup();
  try {
    const ask = createExploreChat({ session: t.port, turn: async () => (await t.tool({ action: "stop" }), { text: "done" }) });
    const running = ask({ text: "explore this app for 2 minutes", session_id: "c1", addonPane: "p1", agent: "missioner" });
    await t.approveWhen(/God's Eye View/);
    await running;
    assert.equal(t.shell.opened.length, 0);
  } finally {
    t.done();
  }
});

test("D93b: an address that cannot be reached is a plain line, no card, and the attached pane is left alone", async () => {
  const t = setup();
  try {
    const ask = createExploreChat({ session: t.port, turn: async () => ({ text: "never" }) });
    const say = await ask({ text: "explore https://nowhere.example.org", session_id: "c1", addonPane: "p1", agent: "missioner" });
    assert.match(say ?? "", /could not open https:\/\/nowhere\.example\.org/);
    assert.equal(t.approvals.pending().length, 0);
    assert.equal(t.shell.acts.length, 0);
  } finally {
    t.done();
  }
});

// keep the row type exercised (the port's open gives the chat a pane row)
test("D93b: the port's open gives an owner-opened row for the new pane", async () => {
  const t = setup();
  try {
    const row: ExplorePaneRow = await t.port.open!("https://example.com", "missioner");
    assert.equal(row.pane_id, "p2");
    assert.equal(row.title, "Example Domain");
    assert.equal(row.owner_opened, true);
    await assert.rejects(t.port.open!("ftp://example.com"), /http/);
    await assert.rejects(t.port.open!("https://nowhere.example.org"), /did not answer/);
  } finally {
    t.done();
  }
});
