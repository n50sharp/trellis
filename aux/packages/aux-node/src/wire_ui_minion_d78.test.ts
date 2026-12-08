// D78 (Kheira v1.0.3): "explore" typed in the minion page chat or the add-on's side panel is run by Kheira (one approval, the app the
// owner sees), the add-on's tab context is kept for the chat without changing the body the page route reads.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { ExplorePaneRow, ExploreSessionPort } from "../../mission/src/assist/explore_chat.ts";
import { attachedTabPane, createAddonContextSniffer, createMinionChat, type AddonMessageContext } from "./wire_ui_minion.ts";

const TAB: ExplorePaneRow = { pane_id: "x-7-abcdef", app: "127.0.0.1", title: "God's Eye View", url: "http://127.0.0.1:42003/", owner_opened: true, in_canvas: false, via_addon: true };
const CANVAS: ExplorePaneRow = { pane_id: "p1", app: "http://box", title: "Mission Control", owner_opened: true, in_canvas: true };
const CTX: AddonMessageContext = { active_tab: { tab_id: 7, title: "God's Eye View", url: "http://127.0.0.1:42003/" }, attached_tabs: [{ tab_id: 7, title: "God's Eye View", url: "http://127.0.0.1:42003/" }] };

function rig(o: { deny?: boolean; explore?: boolean; fast?: boolean } = {}) {
  const log: string[] = [];
  const starts: Array<{ pane_id: string; agent?: string }> = [];
  let active = false;
  let panesCalls = 0;
  const port: ExploreSessionPort = {
    panes: () => (panesCalls++, [TAB, CANVAS]),
    async start(p) {
      log.push("start");
      starts.push({ pane_id: p.pane_id, ...(p.agent ? { agent: p.agent } : {}) });
      if (o.deny) throw Object.assign(new Error("no"), { code: "E_DENIED" });
      active = true;
      return { session_id: "lr-1", pane_id: p.pane_id, app: "God's Eye View", ends_at: new Date(Date.now() + 600_000).toISOString(), minutes: p.minutes };
    },
    status: () => ({ active, steps: 3 }),
    async finish() {
      log.push("finish");
      active = false;
      return { saved: [{ title: "God's Eye View: Open machines", steps: 3 }], steps: 3, refused: 1 };
    },
  };
  const prompts: Array<[string, string]> = [];
  let begins = 0;
  let ends = 0;
  const watched: Array<{ prompt: string; session_id: string }> = [];
  const chat = createMinionChat({
    ...(o.fast
      ? {
          // O9 review: a stand-in for the node's JEV watch (the real one records one fast_decision per finished turn it wraps)
          fast: {
            wrap: (turn: (req: { prompt: string; session_id: string }) => Promise<string>) => async (req: { prompt: string; session_id: string }) => {
              watched.push(req);
              return turn(req);
            },
          },
        }
      : {}),
    turns: async () => ({
      turn: async (a: string, t: string) => {
        log.push("turn");
        prompts.push([a, t]);
        active = false; // the agent stops the session itself
        return { stop_reason: "end", text: "I mapped the machines page." };
      },
    }),
    agent: async () => "missioner",
    ownerTurns: { begin: () => (begins++, { reports: [], end: () => void ends++ }) } as never,
    ...(o.explore === false
      ? {}
      : {
          explore: {
            session: () => port,
            incoming: (_t: string) => CTX,
            setTimer: () => () => undefined,
          },
        }),
  });
  return { chat, log, starts, prompts, watched, counts: () => ({ begins, ends, panesCalls }) };
}

const ASK = "use exploring skill to explore the god eye view";

test("D78 minion chat: an explore sentence starts ONE session on the add-on tab for the chat's agent, then the turns run", async () => {
  const r = rig();
  const out = await r.chat.ask(ASK);
  assert.equal(r.starts.length, 1);
  assert.deepEqual(r.starts[0], { pane_id: "x-7-abcdef", agent: "missioner" });
  assert.equal(r.log[0], "start", "no normal turn before the session started");
  assert.ok(r.prompts.length >= 1);
  assert.equal(r.prompts[0]![0], "missioner");
  assert.ok(r.prompts[0]![1].includes("[kheira-explore"), r.prompts[0]![1].slice(0, 200));
  assert.equal(r.log.at(-1), "finish");
  assert.ok(out.includes("God's Eye View: Open machines"), out);
  assert.deepEqual(r.chat.history().map((m) => m.role), ["owner", "agent"]);
  assert.equal(r.chat.history()[0]!.text, ASK);
  assert.equal(r.chat.history()[1]!.text, out);
  const c = r.counts();
  assert.equal(c.begins, r.prompts.length);
  assert.equal(c.ends, r.prompts.length);
});

test("D78 minion chat: a denied start is a plain line and no turn", async () => {
  const r = rig({ deny: true });
  const out = await r.chat.ask(ASK);
  assert.match(out, /did not approve/i);
  assert.deepEqual(r.log, ["start"]);
  assert.equal(r.prompts.length, 0);
});

test("D78 minion chat: a normal message never touches the session; without the explore dep an explore sentence takes the normal path", async () => {
  const r = rig();
  const out = await r.chat.ask("what is my disk space");
  assert.equal(out, "I mapped the machines page.");
  assert.deepEqual(r.log, ["turn"]);
  assert.equal(r.counts().panesCalls, 0);
  const old = rig({ explore: false });
  await old.chat.ask(ASK);
  assert.deepEqual(old.log, ["turn"]);
  assert.equal(old.starts.length, 0);
  assert.equal(old.prompts[0]![1].includes("[kheira-explore"), false);
});

test("D78 attachedTabPane: active tab by id, by url, the only attached tab, none; never a non-add-on row", () => {
  const other: ExplorePaneRow = { pane_id: "x-9-123456", app: "example.com", title: "Example", url: "https://example.com/", owner_opened: true, via_addon: true };
  const rows = [TAB, other, CANVAS];
  assert.equal(attachedTabPane(rows, { active_tab: { tab_id: 7 } }), "x-7-abcdef");
  assert.equal(attachedTabPane(rows, { active_tab: { tab_id: 99, url: "https://example.com/" } }), "x-9-123456");
  assert.equal(attachedTabPane(rows, { attached_tabs: [{ tab_id: 9 }] }), "x-9-123456");
  assert.equal(attachedTabPane(rows, {}), undefined);
  assert.equal(attachedTabPane([CANVAS], { active_tab: { tab_id: 7, url: "http://box" } }), undefined);
  assert.equal(attachedTabPane([{ ...CANVAS, pane_id: "x-7-aaaaaa" }], { active_tab: { tab_id: 7 } }), undefined);
});

async function sniffServer(sniffer: ReturnType<typeof createAddonContextSniffer>) {
  const server = http.createServer(async (req, res) => {
    if (await sniffer.handler(req, res)) return;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c as string));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ got: Buffer.concat(chunks).toString("utf8") }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = async (path: string, body?: string, method = "POST") => ((await (await fetch(base + path, { method, ...(body !== undefined ? { body, headers: { "content-type": "application/json" } } : {}) })).json()) as { got: string }).got;
  const close = async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  };
  return { send, close };
}

test("D78 add-on context sniffer: keeps the add-on's tabs for the chat, the route still reads the same body", async () => {
  let clock = 1_000;
  const sniffer = createAddonContextSniffer({ now: () => clock, maxAgeMs: 500 });
  const s = await sniffServer(sniffer);
  try {
    const body = JSON.stringify({ screen: "browser", text: "explore this", context: { active_tab: { tab_id: 7 } } });
    assert.equal(await s.send("/mission/api/assist", body), body);
    assert.deepEqual(sniffer.take("explore this"), { active_tab: { tab_id: 7 } });
    assert.equal(sniffer.take("explore this"), undefined, "once only");

    await s.send("/mission/api/assist", body);
    assert.equal(sniffer.take("something else"), undefined);

    await s.send("/mission/api/assist", body);
    clock += 501;
    assert.equal(sniffer.take("explore this"), undefined, "expired");

    assert.equal(await s.send("/mission/api/other", body), body);
    assert.equal(sniffer.take("explore this"), undefined);
    assert.equal(await s.send("/mission/api/assist", undefined, "GET"), "");
    assert.equal(sniffer.take("explore this"), undefined);

    assert.equal(await s.send("/mission/api/assist", "not json {"), "not json {");
    assert.equal(sniffer.take("not json {"), undefined);

    const op = JSON.stringify({ screen: "operate", text: "explore this", context: { active_tab: { tab_id: 7 } } });
    assert.equal(await s.send("/mission/api/assist", op), op);
    assert.equal(sniffer.take("explore this"), undefined);
  } finally {
    await s.close();
  }
});

test("O9 review: every turn of an explore request in the minion chat goes through the JEV watch (once each), the answer is unchanged", async () => {
  const plain = rig();
  const expected = await plain.chat.ask(ASK);
  const r = rig({ fast: true });
  const out = await r.chat.ask(ASK);
  assert.equal(out, expected, "watch only: the answer is the same");
  assert.ok(r.prompts.length >= 1);
  assert.equal(r.watched.length, r.prompts.length, "one watched turn per agent turn");
  assert.ok(r.watched[0]!.prompt.includes("[kheira-explore"));
  // R181 review fix: the exploring's turns run in their own agent session, so the chat's session stays free for questions
  assert.equal(r.watched[0]!.session_id, "minion-page~explore");
  assert.equal(r.counts().begins, r.prompts.length, "the owner's turn still counts as the owner's");
  assert.equal(r.counts().ends, r.prompts.length);
  // a normal message is still watched once
  const n = rig({ fast: true });
  await n.chat.ask("what is my disk space");
  assert.equal(n.watched.length, 1);
});
