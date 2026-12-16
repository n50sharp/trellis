// The side panel "Learn on this tab" -> Watch/Learn against a fake node that answers like an older
// node routes (mission/src/browserext/http.ts learn/*, wired by aux-node/src/wire_learn.ts): one approval, start, record,
// stop, save. Also the refusals: each one must reach the owner as a plain reason.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import {
  decideChatApproval,
  fetchLearnStatus,
  startWatchLearn,
  stopWatchLearn,
  formatWatchLearnTimer,
  type ExtLearnStatus,
  applyChatPoll,
  fetchAssistView,
  startNewAssistChat,
  type AssistChatMessage,
  buildChatItems,
  approvalIsOpen,
  approvalNote,
  chatPollDelayMs,
  CHAT_COMMANDS,
  commandUsage,
  parseChatCommand,
  sendChatCommand,
  slashMatches,
  type ChatStepLine,
  getVerbose,
  setVerbose,
  type StorageLike,
  verboseAnswer,
  getAssistSessionId,
  sendAssistMessage,
  setAssistSessionId,
  startNewChatSession,
  CHAT_POLL_LIVE_MS,
  mergeAssistPoll,
  pollAssistMission,
  createOpenQuestions,
} from "./sidepanel_api.ts";

interface FakeOpts {
  /** How long a request takes to reach the node (a remote node over the tailnet is slow); the approval exists only after that. */
  arrivalMs?: number;
  apprentice?: boolean;
  attached?: boolean;
  /** Answer every learn route with this status and body (a proxy in the way, a node without learning). */
  raw?: { status: number; body: string; type?: string };
}

function fakeNode(o: FakeOpts = {}) {
  let seq = 0;
  const apprentice = o.apprentice !== false;
  const attached = o.attached !== false;
  const pending: Array<{ id: string; what: string; resolve: (d: "approve" | "deny") => void }> = [];
  let rec: { id: string; name: string; started_at: string; steps: number; secrets: number } | null = null;
  let api: { id: string; started_at: string; ends_at: string; calls: number; seen: number } | null = null;
  const log: string[] = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = chunks.length > 0 ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>) : {};
      const send = (status: number, data: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(data));
      };
      const fail = (status: number, code: string, message: string) => send(status, { error: { code, message } });
      log.push(`${req.method} ${url.pathname}`);
      if (o.raw) {
        res.writeHead(o.raw.status, { "Content-Type": o.raw.type ?? "text/html" });
        res.end(o.raw.body);
        return;
      }
      const run = (): void => {
        if (req.method === "GET" && url.pathname === "/mission/api/browser/learn/status") {
          if (!attached) return send(200, { attached: false, mode: null, api: { learning: false, session: null }, rec: { recording: false, session: null }, approvals: [] });
          return send(200, {
            attached: true,
            pane_id: "x-11-a",
            mode: apprentice ? "advisor" : "assist",
            cap_ms: 600_000,
            api: { learning: api !== null, session: api },
            rec: { recording: rec !== null, session: rec, ...(rec ? { ends_at: new Date(Date.parse(rec.started_at) + 600_000).toISOString() } : {}) },
            approvals: pending.map((p) => ({ id: p.id, what: p.what, state: "pending" })),
          });
        }
        if (req.method === "POST" && url.pathname === "/mission/api/assist/approval") {
          const idx = pending.findIndex((p) => p.id === body.request_id);
          if (idx < 0) return fail(404, "E_NOT_FOUND", "approval request is no longer pending");
          pending.splice(idx, 1)[0]!.resolve(body.decision === "approve" ? "approve" : "deny");
          return send(200, { request_id: body.request_id, state: body.decision === "approve" ? "approved" : "denied" });
        }
        if (!attached) return fail(404, "E_NOT_FOUND", "that tab is not attached");
        if (req.method === "POST" && url.pathname === "/mission/api/browser/learn/watch/start") {
          if (!apprentice) return fail(403, "E_NEEDS_APPRENTICE", "Learning needs Apprentice mode. Switch this machine to Apprentice, then try again.");
          if (rec) return fail(409, "E_CONFLICT", "already watching you on this tab; stop that one first");
          // ONE approval for the watch and the data capture together
          void new Promise<"approve" | "deny">((resolve) => pending.push({ id: `ap-${++seq}`, what: "Watch your steps and record this app's data calls on Inbox, effibit01, for up to 10 minutes.", resolve })).then((d) => {
            if (d !== "approve") return fail(403, "E_DENIED", "the owner did not approve watching and learning this tab; nothing was recorded");
            const t = new Date().toISOString();
            rec = { id: "lr-1", name: String(body.name), started_at: t, steps: 0, secrets: 0 };
            api = { id: "la-1", started_at: t, ends_at: new Date(Date.now() + 600_000).toISOString(), calls: 0, seen: 0 };
            send(200, { rec: { session: rec, ends_at: new Date(Date.now() + 600_000).toISOString() }, api: { session: api } });
          });
          return;
        }
        if (req.method === "POST" && url.pathname === "/mission/api/browser/learn/rec/stop") {
          if (!rec) return fail(404, "E_NOT_FOUND", "not watching on this tab");
          const steps = rec.steps;
          const name = rec.name;
          rec = null;
          return send(200, steps > 0 ? { skill: { id: "learned-inbox-x", title: `Inbox: ${name}`, steps } } : { skill: null, message: "No steps were recorded, so nothing was saved." });
        }
        if (req.method === "POST" && url.pathname === "/mission/api/browser/learn/api/stop") {
          if (!api) return fail(404, "E_NOT_FOUND", "not capturing on this tab");
          api = null;
          return send(200, { message: "Saved 3 data calls." });
        }
        fail(404, "E_NOT_FOUND", "not found");
      };
      if (o.arrivalMs && url.pathname.endsWith("/watch/start")) setTimeout(run, o.arrivalMs);
      else run();
    });
  });
  return {
    server,
    log,
    step: () => {
      if (rec) rec.steps += 1;
      if (api) api.calls += 2;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
    async listen(): Promise<string> {
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const a = server.address();
      assert.ok(a && typeof a === "object");
      return `http://127.0.0.1:${a.port}`;
    },
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("D89: one approval, start, record, stop, save (the side panel's own calls, in its own order)", async () => {
  const node = fakeNode();
  const nodeOrigin = await node.listen();
  try {
    const started = startWatchLearn({ nodeOrigin, sessionToken: "tok", tabId: 11, name: "Check inbox", appName: "Inbox" });
    // the panel looks at the status 150 ms after the click and shows what waits
    await sleep(150);
    const st = await fetchLearnStatus({ nodeOrigin, sessionToken: "tok", tabId: 11 });
    assert.equal(st.approvals.length, 1, "exactly one approval card for the watch and the data capture");
    assert.match(st.approvals[0]!.what, /Watch your steps/);
    await decideChatApproval({ nodeOrigin, sessionToken: "tok", requestId: st.approvals[0]!.id, decision: "approve" });
    const res = await started;
    assert.deepEqual([res.recOk, res.apiOk, res.error], [true, true, ""]);
    assert.match(res.message, /Watching and learning this tab/);

    const live = await fetchLearnStatus({ nodeOrigin, sessionToken: "tok", tabId: 11 });
    assert.equal(live.rec.recording, true);
    assert.equal(live.api.learning, true);
    assert.equal(live.approvals.length, 0);
    node.step();
    node.step();
    const timer = formatWatchLearnTimer(await fetchLearnStatus({ nodeOrigin, sessionToken: "tok", tabId: 11 }));
    assert.match(timer, /^00:0\d \/ 10:00 · 2 steps · 4 calls$/);

    const stopped = await stopWatchLearn({ nodeOrigin, sessionToken: "tok", tabId: 11, recOn: live.rec.recording, apiOn: live.api.learning });
    assert.deepEqual([stopped.recStopped, stopped.apiStopped, stopped.error], [true, true, ""]);
    assert.match(stopped.message, /Saved "Inbox: Check inbox"\./);
    const after = await fetchLearnStatus({ nodeOrigin, sessionToken: "tok", tabId: 11 });
    assert.deepEqual([after.rec.recording, after.api.learning], [false, false]);
  } finally {
    await node.close();
  }
});

test("D89: a node that is slow to answer (remote tailnet) still shows the approval card: the panel's first look at 150 ms must not give up", async () => {
  const node = fakeNode({ arrivalMs: 400 });
  const nodeOrigin = await node.listen();
  try {
    const started = startWatchLearn({ nodeOrigin, tabId: 11, name: "Check inbox" });
    await sleep(150);
    // the panel only keeps polling while it has seen an approval or a session, so this one look has to wait for the card
    const st = await fetchLearnStatus({ nodeOrigin, tabId: 11 });
    assert.equal(st.approvals.length, 1, "the approval card is shown, not an empty status");
    await decideChatApproval({ nodeOrigin, requestId: st.approvals[0]!.id, decision: "approve" });
    assert.equal((await started).recOk, true);
  } finally {
    await node.close();
  }
});

test("D89: a status look with no watch start pending answers at once (no waiting)", async () => {
  const node = fakeNode();
  const nodeOrigin = await node.listen();
  try {
    const t0 = Date.now();
    const st = await fetchLearnStatus({ nodeOrigin, tabId: 11 });
    assert.equal(st.approvals.length, 0);
    assert.ok(Date.now() - t0 < 300);
  } finally {
    await node.close();
  }
});

test("D89: Deny says so in plain words and records nothing", async () => {
  const node = fakeNode();
  const nodeOrigin = await node.listen();
  try {
    const started = startWatchLearn({ nodeOrigin, tabId: 11, name: "Check inbox" });
    await sleep(100);
    const st = await fetchLearnStatus({ nodeOrigin, tabId: 11 });
    await decideChatApproval({ nodeOrigin, requestId: st.approvals[0]!.id, decision: "deny" });
    const res = await started;
    assert.deepEqual([res.recOk, res.apiOk], [false, false]);
    assert.match(res.error, /did not approve/);
  } finally {
    await node.close();
  }
});

const refusal = async (o: FakeOpts, name = "Check inbox") => {
  const node = fakeNode(o);
  const nodeOrigin = await node.listen();
  try {
    return await startWatchLearn({ nodeOrigin, sessionToken: "tok", tabId: 11, name });
  } finally {
    await node.close();
  }
};

test("D89: the node refuses -> the panel shows a plain reason", async () => {
  const noApprentice = await refusal({ apprentice: false });
  assert.deepEqual([noApprentice.recOk, noApprentice.apiOk], [false, false]);
  assert.match(noApprentice.error, /Apprentice mode/);

  const notAttached = await refusal({ attached: false });
  assert.match(notAttached.error, /not attached/i);
  assert.match(notAttached.error, /attach/i);

  await assert.rejects(refusal({}, "   "), /Enter a skill name first\./);
});

test("D89: no raw codes or status numbers reach the owner: proxy page, signed-out token, old node, node down", async () => {
  const proxy = await refusal({ raw: { status: 502, body: "<html>Bad Gateway</html>" } });
  assert.doesNotMatch(proxy.error, /Request failed|502|<html/);
  assert.match(proxy.error, /node/i);
  assert.match(proxy.error, /try again/i);

  const signedOut = await refusal({ raw: { status: 401, body: JSON.stringify({ error: { code: "E_UNAUTHENTICATED", message: "no session for this token" } }), type: "application/json" } });
  assert.match(signedOut.error, /pair|sign|connect/i);

  const oldNode = await refusal({ raw: { status: 404, body: "not found", type: "text/plain" } });
  assert.doesNotMatch(oldNode.error, /Request failed/);
  assert.match(oldNode.error, /older|update|not available/i);

  const node = fakeNode();
  const nodeOrigin = await node.listen();
  await node.close(); // nothing listens there any more
  const down = await startWatchLearn({ nodeOrigin, tabId: 11, name: "Check inbox" });
  assert.deepEqual([down.recOk, down.apiOk], [false, false]);
  assert.doesNotMatch(down.error, /fetch failed|ECONNREFUSED|TypeError|Failed to fetch/);
  assert.match(down.error, /reach the node/i);
});

test("D89: stopping with a node that went away says what happened, in plain words", async () => {
  const node = fakeNode();
  const nodeOrigin = await node.listen();
  await node.close();
  const r = await stopWatchLearn({ nodeOrigin, tabId: 11, recOn: true, apiOn: true });
  assert.deepEqual([r.recStopped, r.apiStopped], [false, false]);
  assert.match(r.error, /reach the node/i);
  assert.doesNotMatch(r.error, /fetch failed|ECONNREFUSED|TypeError/);
});

test("D89: stop with nothing recorded says so (no skill saved), not a blank", async () => {
  const node = fakeNode();
  const nodeOrigin = await node.listen();
  try {
    const started = startWatchLearn({ nodeOrigin, tabId: 11, name: "Empty" });
    await sleep(100);
    const st: ExtLearnStatus = await fetchLearnStatus({ nodeOrigin, tabId: 11 });
    await decideChatApproval({ nodeOrigin, requestId: st.approvals[0]!.id, decision: "approve" });
    await started;
    const r = await stopWatchLearn({ nodeOrigin, tabId: 11, recOn: true, apiOn: true });
    assert.match(r.message, /No steps were recorded|nothing was saved/i);
  } finally {
    await node.close();
  }
});

// New chat in the add-on's side panel starts empty and old messages never come back, and a New chat
// pressed on the minion page empties the add-on's chat on its next poll. Against a real HTTP node that answers like the
// minion page (one log, GET names the chat session, New chat clears it and starts another, an old answered approval is dropped).
function pageNode() {
  let n = 0;
  let log: AssistChatMessage[] = [
    { msg_id: "c0", role: "owner", text: "old question", at: "2026-12-04T10:00:00.000Z" },
    { msg_id: "c1", role: "agent", text: "old answer", at: "2026-12-04T10:00:01.000Z" },
  ];
  const approvals = (): AssistChatMessage[] => [
    // asked and answered before New chat: gone after it
    ...(n === 0 ? [{ msg_id: "ap-run:1", role: "agent" as const, text: "Approved: open the price list.", at: "2026-12-04T10:00:02.000Z", approval: { request_id: "run:1", state: "approved" } } as AssistChatMessage] : []),
    // still waiting: stays
    { msg_id: "ap-run:2", role: "agent", text: "I need your approval to do this: pay.", at: "2026-12-04T10:00:03.000Z", approval: { request_id: "run:2", state: "pending" } } as AssistChatMessage,
  ];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    req.resume();
    req.on("end", () => {
      if (url.pathname === "/mission/api/assist" && req.method === "GET") return send(200, { messages: [...log, ...approvals()], session_id: n === 0 ? "minion-page" : `minion-page-${n}` });
      if (url.pathname === "/mission/api/assist/new" && req.method === "POST") {
        n += 1;
        log = [];
        return send(200, { session_id: `minion-page-${n}` });
      }
      send(404, { error: { code: "E_NOT_FOUND", message: "no" } });
    });
  });
  return {
    pageNewChat: () => {
      n += 1;
      log = [];
    },
    async start(): Promise<string> {
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

test("D101: add-on New chat, then 3 polls: empty except the approval still waiting; an answered old one does not come back", async () => {
  const node = pageNode();
  const origin = await node.start();
  try {
    let chat: AssistChatMessage[] = [];
    let seen: string | null = null;
    const poll = async () => {
      const r = applyChatPoll({ messages: chat, seen }, await fetchAssistView({ nodeOrigin: origin, sessionId: "assist-browser-old" }), false);
      chat = r.messages;
      seen = r.seen;
    };
    await poll();
    chat.push({ msg_id: "local-1", role: "owner", text: "old question", at: "2026-12-04T10:00:00.000Z" }, { msg_id: "c1", role: "agent", text: "old answer", at: "2026-12-04T10:00:01.000Z" });
    assert.equal(chat.length, 4, "the panel's own old lines, the old answered approval, the waiting approval");

    const nc = await startNewAssistChat({ nodeOrigin: origin });
    assert.ok(nc.supported);
    if (nc.supported) seen = nc.session_id; // what the side panel does
    chat = []; // and the panel empties its own list
    for (let i = 0; i < 3; i++) {
      await poll();
      assert.deepEqual(chat.map((m) => m.msg_id), ["ap-run:2"], `poll ${i + 1}`);
    }
  } finally {
    await node.close();
  }
});

test("D101: a New chat pressed on the minion page empties the add-on's chat on its next poll (once), and it stays empty", async () => {
  const node = pageNode();
  const origin = await node.start();
  try {
    let chat: AssistChatMessage[] = [];
    let seen: string | null = null;
    const poll = async () => {
      const r = applyChatPoll({ messages: chat, seen }, await fetchAssistView({ nodeOrigin: origin }), false);
      chat = r.messages;
      seen = r.seen;
      return r;
    };
    await poll();
    chat.push({ msg_id: "local-1", role: "owner", text: "old question", at: "2026-12-04T10:00:00.000Z" }, { msg_id: "c1", role: "agent", text: "old answer", at: "2026-12-04T10:00:01.000Z" });
    node.pageNewChat();
    const r = await poll();
    assert.equal(r.changed, true);
    assert.deepEqual(chat.map((m) => m.msg_id), ["ap-run:2"]);
    for (let i = 0; i < 3; i++) await poll();
    assert.deepEqual(chat.map((m) => m.msg_id), ["ap-run:2"]);
  } finally {
    await node.close();
  }
});

test("D101: a node that names no chat session (the overlord) never empties the add-on's chat", () => {
  const mine: AssistChatMessage[] = [{ msg_id: "local-1", role: "owner", text: "kept", at: "2026-12-04T10:00:00.000Z" }];
  const r = applyChatPoll({ messages: mine, seen: "minion-page" }, { messages: [], working: false, mission: null }, false);
  assert.deepEqual(r.messages.map((m) => m.msg_id), ["local-1"]);
  assert.equal(r.seen, "minion-page");
});

// Sidepanel normalizes approval `deadline` into `expires_at` via `withApprovalDeadlines`.
function makeStubEl(): any {
  const el: any = {
    textContent: "",
    hidden: false,
    disabled: false,
    value: "",
    className: "",
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 0,
    dataset: {},
    setAttribute: () => {},
    addEventListener: () => {},
    closest: () => makeStubEl(),
    append: () => {},
    after: () => {},
    querySelector: () => makeStubEl(),
    requestSubmit: () => {},
  };
  return el;
}

const chatLogEl = makeStubEl();
let chatLogClearCount = 0;
let chatLogText = "";
Object.defineProperty(chatLogEl, "textContent", {
  get: () => chatLogText,
  set: (v: string) => {
    chatLogText = v;
    if (v === "") chatLogClearCount += 1;
  },
});

if (!(globalThis as any).document) {
  (globalThis as any).document = {
    title: "",
    getElementById: (id: string) => (id === "chat-log" ? chatLogEl : makeStubEl()),
    querySelector: () => makeStubEl(),
    createElement: () => makeStubEl(),
  };
}
if (!(globalThis as any).chrome) {
  (globalThis as any).chrome = {
    runtime: {
      getManifest: () => ({ version: "1.0.0" }),
      sendMessage: async () => ({ ok: false }),
      onMessage: { addListener: () => {} },
    },
    tabs: {
      query: async () => [],
      onActivated: { addListener: () => {} },
    },
    permissions: {
      contains: async () => false,
      request: async () => false,
    },
  };
}

const origSetInterval = globalThis.setInterval;
globalThis.setInterval = ((...args: unknown[]) => {
  const t = (origSetInterval as (...a: unknown[]) => { unref?: () => void })(...args);
  t?.unref?.();
  return t;
}) as typeof globalThis.setInterval;

const sidepanelMod = (await import("./sidepanel.ts")) as Record<string, any>;
globalThis.setInterval = origSetInterval;

test("D79: withApprovalDeadlines normalizes deadline so buildChatItems shows timeout note only after deadline", () => {
  const withApprovalDeadlines = sidepanelMod.withApprovalDeadlines;
  assert.equal(typeof withApprovalDeadlines, "function", "withApprovalDeadlines must be exported from sidepanel.ts");

  const msg: AssistChatMessage & { approval: { deadline?: string } } = {
    msg_id: "apr-run:7",
    role: "agent",
    text: "I need your approval to do this: explore the Inbox page.",
    at: "2026-12-03T10:00:00.000Z",
    approval: {
      request_id: "run:7",
      state: "pending",
      summary: "explore the Inbox page",
      deadline: "2026-12-03T10:01:00.000Z",
    },
  };

  const normalized = withApprovalDeadlines([msg]);
  const expired = buildChatItems(normalized, {
    thinking: false,
    nowMs: Date.parse("2026-12-03T10:02:00.000Z"),
  });
  assert.match(expired[0]!.note, /This request ran out of time/);

  const active = buildChatItems(normalized, {
    thinking: false,
    nowMs: Date.parse("2026-12-03T10:00:30.000Z"),
  });
  assert.match(active[0]!.note ?? "", /Runs out of time in less than a minute/, "R113k: while it waits the line shows how long is left");
});

test("D79b: withApprovalDeadlines accepts epoch-ms deadline and shows timeout note after deadline", () => {
  const withApprovalDeadlines = sidepanelMod.withApprovalDeadlines;
  const deadlineMs = Date.parse("2026-12-03T10:01:00.000Z");

  const msg: AssistChatMessage & { approval: { deadline?: number } } = {
    msg_id: "apr-run:8",
    role: "agent",
    text: "I need your approval to do this: click Send.",
    at: "2026-12-03T10:00:00.000Z",
    approval: {
      request_id: "run:8",
      state: "pending",
      summary: "click Send",
      deadline: deadlineMs,
    },
  };

  const normalized = withApprovalDeadlines([msg]);
  const expired = buildChatItems(normalized, {
    thinking: false,
    nowMs: deadlineMs + 60_000,
  });
  assert.match(expired[0]!.note ?? "", /This request ran out of time/);

  const active = buildChatItems(normalized, {
    thinking: false,
    nowMs: deadlineMs - 30_000,
  });
  assert.match(active[0]!.note ?? "", /Runs out of time in less than a minute/, "R113k: while it waits the line shows how long is left");
});

test("D79b: unchanged poll with pending approval does not re-render or reset owner scroll", () => {
  const applyPoll = sidepanelMod.applyPoll;
  const renderChat = sidepanelMod.renderChat;
  assert.equal(typeof applyPoll, "function", "applyPoll must be exported from sidepanel.ts");
  assert.equal(typeof renderChat, "function", "renderChat must be exported from sidepanel.ts");

  const futureDeadline = Date.now() + 300_000;
  const pendingMsg: AssistChatMessage & { approval: { deadline?: number } } = {
    msg_id: "apr-run:9",
    role: "agent",
    text: "I need your approval to do this: open tab.",
    at: "2026-12-03T10:00:00.000Z",
    approval: {
      request_id: "run:9",
      state: "pending",
      summary: "open tab",
      deadline: futureDeadline,
    },
  };

  // Initial poll with new approval renders and scrolls to bottom
  chatLogEl.scrollHeight = 500;
  chatLogEl.clientHeight = 200;
  chatLogEl.scrollTop = 0;
  applyPoll({ messages: [pendingMsg], working: false });
  assert.equal(chatLogEl.scrollTop, 500, "new approval message should scroll to bottom");

  // Owner scrolls up
  chatLogEl.scrollTop = 100;
  const rendersBefore = chatLogClearCount;

  // Unchanged poll while approval is still pending: no re-render, scroll kept
  applyPoll({ messages: [pendingMsg], working: false });
  assert.equal(chatLogClearCount, rendersBefore, "unchanged poll must not re-render");
  assert.equal(chatLogEl.scrollTop, 100, "unchanged poll must keep owner scroll position");

  // Re-render without a new message (e.g. approval state updated) still keeps owner scroll
  const approvedMsg: AssistChatMessage = {
    ...pendingMsg,
    text: "Approved: open tab.",
    approval: { request_id: "run:9", state: "approved", decided_at: "2026-12-03T10:00:10.000Z" },
  };
  applyPoll({ messages: [approvedMsg], working: false });
  assert.equal(chatLogClearCount, rendersBefore + 1, "changed approval should re-render");
  assert.equal(chatLogEl.scrollTop, 100, "updating existing message must keep owner scroll position");

  // A new message arriving scrolls to bottom even if owner was scrolled up
  const secondMsg: AssistChatMessage = {
    msg_id: "apr-run:10",
    role: "agent",
    text: "I need your approval to do this: submit form.",
    at: "2026-12-03T10:00:20.000Z",
    approval: {
      request_id: "run:10",
      state: "pending",
      summary: "submit form",
      deadline: futureDeadline,
    },
  };
  applyPoll({ messages: [approvedMsg, secondMsg], working: false });
  assert.equal(chatLogEl.scrollTop, 500, "new message arriving should scroll to bottom");
});

// The side panel shows the same 15 minute countdown and end as Agent Chat, and slows its poll for an old approval.
const MIN = 60_000;
const T0 = Date.parse("2026-12-05T10:00:00.000Z");

const approvalMsg = (over: Partial<NonNullable<AssistChatMessage["approval"]>> = {}): AssistChatMessage => ({
  msg_id: "apr-run:7",
  role: "agent",
  text: "I need your approval to do this: explore the Inbox page. You have 15 minutes to answer.",
  at: new Date(T0).toISOString(),
  approval: { request_id: "run:7", state: "pending", summary: "explore the Inbox page", expires_at: new Date(T0 + 15 * MIN).toISOString(), ...over },
});

test("an open approval shows how long is left and keeps Approve / Deny; at 15 minutes it says it ran out of time and the buttons go", () => {
  const m = approvalMsg();
  const early = buildChatItems([m], { thinking: false, nowMs: T0 + 2 * MIN })[0]!;
  assert.equal(early.note, "Runs out of time in 13 minutes.");
  assert.deepEqual(early.approval?.actions.map((a) => a.label), ["Approve", "Deny"]);
  const late = buildChatItems([m], { thinking: false, nowMs: T0 + 15 * MIN })[0]!;
  assert.equal(late.note, "This request ran out of time. Nothing was done.");
  assert.equal(late.approval, undefined, "nothing to approve after the end");
});

test("an approval the node closed as expired or stopped says so and has no buttons", () => {
  const expired = buildChatItems([approvalMsg({ state: "expired" })], { thinking: false, nowMs: T0 + 16 * MIN })[0]!;
  assert.equal(expired.note, "Ran out of time. Nothing was done.");
  assert.equal(expired.approval, undefined);
  const stopped = buildChatItems([approvalMsg({ state: "cancelled", stopped: true })], { thinking: false, nowMs: T0 + MIN })[0]!;
  assert.equal(stopped.note, "Stopped. Nothing was done.");
  assert.equal(stopped.approval, undefined);
  assert.equal(approvalIsOpen(approvalMsg().approval, T0), true);
  assert.equal(approvalIsOpen(approvalMsg({ state: "expired" }).approval, T0), false);
  assert.equal(approvalNote({ request_id: "x", state: "pending" }, 0), "", "no end time, no line");
});

test("the panel polls every 1.5 s at first, at most every 5 s once an approval has been open for more than a minute, and not at all after it ended", () => {
  const idle = { waiting: false, remoteWorking: false };
  const m = approvalMsg();
  assert.equal(chatPollDelayMs([m], { ...idle, nowMs: T0 + 10_000 }), 1500);
  assert.equal(chatPollDelayMs([m], { ...idle, nowMs: T0 + MIN }), 1500, "one minute exactly is still fast");
  assert.equal(chatPollDelayMs([m], { ...idle, nowMs: T0 + MIN + 1000 }), 5000);
  assert.equal(chatPollDelayMs([m], { waiting: true, remoteWorking: false, nowMs: T0 + 5 * MIN }), 5000, "the agent working does not make it faster");
  assert.equal(chatPollDelayMs([m], { ...idle, nowMs: T0 + 15 * MIN }), 0, "past its end");
  assert.equal(chatPollDelayMs([approvalMsg({ state: "expired" })], { ...idle, nowMs: T0 + 3 * MIN }), 0);
  assert.equal(chatPollDelayMs([approvalMsg({ state: "cancelled", stopped: true })], { ...idle, nowMs: T0 + 3 * MIN }), 0);
  assert.equal(chatPollDelayMs([], { waiting: true, remoteWorking: false, nowMs: T0 }), 1500, "the agent answering still polls fast with no approval");
  assert.equal(chatPollDelayMs([], { ...idle, nowMs: T0 }), 0);
});

// Chat commands in the side panel's API layer (sidepanel.ts itself needs a browser: chrome.* and a real DOM at load).
test("CHAT_COMMANDS: new, stop, steer, btw, verbose, each with a plain line", () => {
  assert.deepEqual(CHAT_COMMANDS.map((c) => c.name), ["new", "stop", "steer", "btw", "verbose"]);
  for (const c of CHAT_COMMANDS) {
    assert.ok(c.usage.startsWith(`/${c.name}`));
    assert.ok(c.line.length > 10);
  }
});

test("parseChatCommand", () => {
  assert.deepEqual(parseChatCommand("/stop"), { name: "stop", arg: "" });
  assert.deepEqual(parseChatCommand("/STEER use blue"), { name: "steer", arg: "use blue" });
  assert.deepEqual(parseChatCommand("/btw what now?"), { name: "btw", arg: "what now?" });
  assert.deepEqual(parseChatCommand("/new"), { name: "new", arg: "" });
  assert.equal(parseChatCommand("/foo bar"), null);
  assert.equal(parseChatCommand("hello /stop"), null);
  assert.equal(parseChatCommand(""), null);
});

test("slashMatches", () => {
  assert.deepEqual(slashMatches("/").map((c) => c.name), ["new", "stop", "steer", "btw", "verbose"]);
  assert.deepEqual(slashMatches("/s").map((c) => c.name), ["stop", "steer"]);
  assert.deepEqual(slashMatches("/x"), []);
  assert.deepEqual(slashMatches("hi"), []);
  assert.deepEqual(slashMatches("/stop now"), []);
});

test("commandUsage", () => {
  assert.match(commandUsage("steer"), /^Type \/steer and then/);
  assert.match(commandUsage("btw"), /^Type \/btw and then/);
});

async function withServer(
  handler: (body: Record<string, unknown>, req: http.IncomingMessage, send: (status: number, data: unknown) => void) => void,
  run: (origin: string) => Promise<void>,
) {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>) : {};
      handler(body, req, (status, data) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(data));
      });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
  }
}

test("sendChatCommand posts to /mission/api/assist/command with the browser screen, token and ids", async () => {
  const seen: Array<{ url?: string; method?: string; auth?: string; body: Record<string, unknown> }> = [];
  await withServer(
    (body, req, send) => {
      seen.push({ url: req.url, method: req.method, auth: req.headers.authorization, body });
      send(200, { msg_id: "c-1", say: "side answer", side: true });
    },
    async (origin) => {
      const r = await sendChatCommand({ nodeOrigin: origin, sessionToken: "tok-1", command: "btw", text: "how far?", missionId: "m1", sessionId: "s1" });
      assert.deepEqual(r, { msg_id: "c-1", say: "side answer", side: true });
      assert.equal(seen[0]!.url, "/mission/api/assist/command");
      assert.equal(seen[0]!.method, "POST");
      assert.match(seen[0]!.auth ?? "", /tok-1/);
      assert.deepEqual(seen[0]!.body, { screen: "browser", command: "btw", text: "how far?", mission_id: "m1", session_id: "s1" });
    },
  );
});

test("sendChatCommand leaves out mission_id and session_id when none, and side when the answer is not a side note", async () => {
  let got: Record<string, unknown> = {};
  await withServer(
    (body, _req, send) => {
      got = body;
      send(200, { msg_id: "c-2", say: "Stopped." });
    },
    async (origin) => {
      const r = await sendChatCommand({ nodeOrigin: origin, command: "stop", text: "" });
      assert.deepEqual(r, { msg_id: "c-2", say: "Stopped." });
      assert.deepEqual(got, { screen: "browser", command: "stop", text: "" });
    },
  );
});

test("sendChatCommand throws the server's message on an error", async () => {
  await withServer(
    (_b, _r, send) => send(409, { error: { code: "E_BUSY", message: "nothing is running" } }),
    async (origin) => {
      await assert.rejects(
        sendChatCommand({ nodeOrigin: origin, command: "steer", text: "x" }),
        (e: unknown) => e instanceof Error && e.message === "nothing is running" && (e as { code?: string }).code === "E_BUSY",
      );
    },
  );
});

test("buildChatItems keeps side: true on a side message", () => {
  const items = buildChatItems(
    [
      { msg_id: "o1", role: "owner", text: "/btw hi", side: true, at: "2026-12-05T10:00:00.000Z" },
      { msg_id: "a1", role: "agent", text: "side answer", side: true, at: "2026-12-05T10:00:01.000Z" },
      { msg_id: "a2", role: "agent", text: "plain", at: "2026-12-05T10:00:02.000Z" },
    ],
    { thinking: false },
  );
  assert.equal(items[0]!.side, true);
  assert.equal(items[1]!.side, true);
  assert.equal(items[2]!.side, undefined);
});

// The add-on side panel's step lines: live under Thinking, folded into "N steps", /verbose on|off.
const STEPS: ChatStepLine[] = [
  { kind: "skill", text: "opened skill: Turn on live flight" },
  { kind: "action", text: "clicked Live Flights" },
  { kind: "result", text: "failed: no field e7", ok: false },
  { kind: "approval", text: "waiting for your approval: Book the flight" },
];

test("R124: the poll's steps show under Thinking, the failed step first; none with verbose off", () => {
  const r = applyChatPoll({ messages: [], seen: null }, { working: true, steps: STEPS });
  assert.deepEqual(r.steps, STEPS);
  const items = buildChatItems([], { thinking: true, liveSteps: r.steps });
  assert.deepEqual(items.map((i) => i.key), ["thinking", "steps-live"]);
  assert.deepEqual(items[1]!.steps!.lines.map((l) => l.text), [STEPS[1], STEPS[2], STEPS[0], STEPS[3]].map((s) => s!.text));
  assert.equal(items[1]!.steps!.lines[1]!.failed, true);
  assert.deepEqual(buildChatItems([], { thinking: true, liveSteps: r.steps, verbose: false }).map((i) => i.key), ["thinking"]);
  assert.deepEqual(applyChatPoll({ messages: [], seen: null }, { working: false }).steps, []);
});

test("R124: a finished answer folds its steps into 'N steps' and opens again", () => {
  const msg: AssistChatMessage = { msg_id: "a1", role: "agent", text: "All set.", at: "2026-12-05T10:00:00Z", steps: STEPS };
  const folded = buildChatItems([msg], { thinking: false })[0]!;
  assert.equal(folded.steps!.label, "▸ 4 steps");
  assert.deepEqual(folded.steps!.lines, [{ text: "failed: no field e7", kind: "result", failed: true }]);
  const open = buildChatItems([msg], { thinking: false, openFolds: new Set(["a1"]) })[0]!;
  assert.equal(open.steps!.open, true);
  assert.equal(open.steps!.lines.length, 4);
  assert.equal(buildChatItems([msg], { thinking: false, verbose: false })[0]!.steps, undefined);
});

test("R124: verbose is on by default, remembered per mission, and /verbose answers in plain words", () => {
  const m = new Map<string, string>();
  const storage: StorageLike = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
  assert.equal(getVerbose(storage, "m1"), true);
  setVerbose(storage, "m1", false);
  assert.equal(getVerbose(storage, "m1"), false);
  assert.equal(getVerbose(storage, "m2"), true);
  assert.deepEqual(parseChatCommand("/verbose off"), { name: "verbose", arg: "off" });
  assert.equal(verboseAnswer("off", true).next, false);
  assert.equal(verboseAnswer("ON", false).next, true);
  const ask = verboseAnswer("", true);
  assert.equal(ask.next, undefined);
  assert.match(ask.say, /^Steps are on\. Type \/verbose on or \/verbose off/);
});

// New chat in the add-on side panel left the old messages. The node could not save its sessions file
// (EPERM), answered 500, and the panel showed the error and kept the old chat. Now New chat always gives the panel a fresh session id
// (kept in storage), and the next history load and message use it, so the old messages are not read again.
function memStorage(): StorageLike {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } as StorageLike;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** A node with a chat log per session; `newMode` "eperm" answers New chat the way a failed sessions-file save did. */
function node(newMode: "ok" | "eperm") {
  const logs: Record<string, Array<{ msg_id: string; role: "owner" | "agent"; text: string; at: string }>> = {
    "assist-browser": [
      { msg_id: "c0", role: "owner", text: "old question", at: "2026-12-07T10:00:00.000Z" },
      { msg_id: "c1", role: "agent", text: "old answer", at: "2026-12-07T10:00:01.000Z" },
    ],
  };
  const urls: string[] = [];
  const sent: Array<{ session_id?: string }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/mission/api/assist/new") {
      if (newMode === "eperm") {
        return json(500, { error: { code: "E_INTERNAL", message: "EPERM: operation not permitted, rename 'C:\\ProgramData\\Trellis\\auxstate\\assist-sessions.json.1.tmp' -> '...assist-sessions.json'" } });
      }
      logs["assist-browser-fresh"] = [];
      return json(200, { session_id: "assist-browser-fresh" });
    }
    if (url.pathname === "/mission/api/assist" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { session_id?: string; text: string };
      sent.push(body);
      const sid = body.session_id || "assist-browser";
      (logs[sid] ??= []).push({ msg_id: "o", role: "owner", text: body.text, at: "" }, { msg_id: "a", role: "agent", text: "new answer", at: "" });
      return json(200, { msg_id: "a", say: "new answer", patch: null });
    }
    if (url.pathname === "/mission/api/assist") {
      urls.push(url.search);
      const sid = url.searchParams.get("session_id") || "assist-browser";
      return json(200, { messages: logs[sid] ?? [], working: false, mission: null });
    }
    return json(404, { error: { code: "E_NOT_FOUND", message: "no" } });
  }) as typeof fetch;
  return { fetchImpl, urls, sent };
}

const opts = { nodeOrigin: "https://ryzen:4443", sessionToken: "tok" };

for (const mode of ["eperm", "ok"] as const) {
  test(`R163: add-on New chat (node answers ${mode === "eperm" ? "500 EPERM" : "ok"}): next history load uses the new session id and has no old messages`, async () => {
    const n = node(mode);
    const storage = memStorage();
    const before = await fetchAssistView({ ...opts, sessionId: getAssistSessionId(storage, null) }, n.fetchImpl);
    assert.equal(before.messages.length, 2, "the old chat is on screen first");
    setAssistSessionId(storage, null, "assist-browser");

    const res = await startNewChatSession({ ...opts, storage }, n.fetchImpl);
    assert.ok(res.supported);
    if (!res.supported) return;
    assert.equal(res.saved, mode === "ok");
    assert.notEqual(res.session_id, "assist-browser");
    assert.equal(getAssistSessionId(storage, null), res.session_id, "the new id is kept in storage");

    const after = await fetchAssistView({ ...opts, sessionId: getAssistSessionId(storage, null) }, n.fetchImpl);
    assert.equal(n.urls[n.urls.length - 1], `?screen=browser&session_id=${encodeURIComponent(res.session_id)}`);
    assert.deepEqual(after.messages, []);
    assert.doesNotMatch(JSON.stringify(after), /old (question|answer)|EPERM/);

    // the next message goes to the new session and its history holds only that
    await sendAssistMessage({ ...opts, text: "fresh question", context: { attached_tabs: [], active_tab: null }, sessionId: getAssistSessionId(storage, null) }, n.fetchImpl);
    assert.equal(n.sent[0]!.session_id, res.session_id);
    const later = await fetchAssistView({ ...opts, sessionId: getAssistSessionId(storage, null) }, n.fetchImpl);
    assert.deepEqual(later.messages.map((m) => m.text), ["fresh question", "new answer"]);
  });
}

test("R163: a node with no New chat route still answers supported:false (the button hides)", async () => {
  const res = await startNewChatSession({ ...opts, storage: memStorage() }, (async () => json(404, {})) as typeof fetch);
  assert.deepEqual(res, { supported: false });
});

// Owner request ("why can't i see the interaction of what the Kheira trying to do, the verbose is zero ... nothing on the chat").
// The add-on's side panel on the node's selected mission: the lines of the mission (step starts, "ran the skill ...", "ran the app
// command ...", "confirmed") that the node sends with the history are shown (before, the poll took only approval cards), a line that
// comes later shows on the next poll, the panel asks again every few seconds while the node says `live`, and New chat hides the lines
// shown so far.
const line = (n: number, text: string): AssistChatMessage => ({ msg_id: `agent:ev-${n}`, role: "agent", text, at: new Date(Date.parse("2026-12-07T14:08:00.000Z") + n * 1000).toISOString(), mission_line: true });
const json_r165 = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json_r165" } });

test("R165: a poll's mission lines join the side panel's chat once, in time order; other non-approval lines are still not taken", () => {
  const mine: AssistChatMessage = { msg_id: "local-1", role: "owner", text: "hello", at: "2026-12-07T14:08:00.500Z" };
  const stray: AssistChatMessage = { msg_id: "am_x", role: "agent", text: "an answer the panel adds itself", at: "2026-12-07T14:08:09.000Z" };
  const a = mergeAssistPoll([mine], { messages: [line(1, "Step 1 of 2: Open the app"), stray] });
  assert.equal(a.changed, true);
  assert.deepEqual(a.messages.map((m) => m.text), ["hello", "Step 1 of 2: Open the app"]);
  const b = mergeAssistPoll(a.messages, { messages: [line(1, "Step 1 of 2: Open the app"), line(2, 'Step 1 of 2 · ran the skill "Open app" -> ok')] });
  assert.deepEqual(b.messages.map((m) => m.text), ["hello", "Step 1 of 2: Open the app", 'Step 1 of 2 · ran the skill "Open app" -> ok']);
  assert.equal(mergeAssistPoll(b.messages, { messages: [line(1, "Step 1 of 2: Open the app")] }).changed, false, "nothing new: unchanged");
});

test("R165: New chat hides the mission lines shown so far (cut), later ones show", () => {
  const old = [line(1, "old one"), line(2, "old two")];
  const r = applyChatPoll({ messages: [], seen: null, cut: old[1]!.at }, { messages: [...old, line(3, "new one")] });
  assert.deepEqual(r.messages.map((m) => m.text), ["new one"]);
  assert.equal(r.cut, old[1]!.at);
});

test("R165: the panel asks again within seconds while the node says the mission is live, and not when it is quiet", () => {
  assert.equal(chatPollDelayMs([], { waiting: false, remoteWorking: false, nowMs: 0 }), 0);
  assert.equal(chatPollDelayMs([], { waiting: false, remoteWorking: false, nowMs: 0, live: true }), CHAT_POLL_LIVE_MS);
  assert.ok(CHAT_POLL_LIVE_MS >= 1500 && CHAT_POLL_LIVE_MS <= 5000);
  assert.equal(chatPollDelayMs([], { waiting: true, remoteWorking: false, nowMs: 0, live: true }), 1500, "a waiting turn keeps the fast poll");
});

test("R165: the history read and the selected-mission poll carry the node's `live`", async () => {
  const fetchImpl = (async () => json_r165({ messages: [line(1, "Step 1 of 2: Open the app")], live: true, mission: { id: "m-1", name: "Test Mission 3" } })) as unknown as typeof fetch;
  const v = await fetchAssistView({ nodeOrigin: "https://ryzen:4443", sessionToken: "t" }, fetchImpl);
  assert.equal(v.live, true);
  assert.equal(v.messages[0]!.mission_line, true);
  const p = await pollAssistMission({ nodeOrigin: "https://ryzen:4443", sessionToken: "t", currentMission: { id: "m-1" } }, fetchImpl);
  assert.equal(p.view.live, true);
  assert.deepEqual(p.view.messages.map((m) => m.text), ["Step 1 of 2: Open the app"]);
});

// The add-on side panel's chat lets the owner send while an answer runs, like the
// Kheira pages' panel (assist-panel.mjs). Reason: the agent could loop and get stuck when the owner asked a few questions in a row.
// Each question is sent at once and drawn "waiting" while an earlier one is answered (the node queues it); each answer goes under its
// own question; a full waiting list (409 E_CONFLICT) marks the line "not sent: too many waiting". sidepanel.ts (browser-only glue)
// drives the same calls.
const lines = (messages: AssistChatMessage[], thinking = false) =>
  buildChatItems(messages, { thinking }).map((i) => (i.role === "thinking" ? i.text : `${i.role}: ${i.text}${i.tag ? ` [${i.tag}]` : ""}`));

test("R181 side panel: three questions typed fast are all sent; each answer lands under its own question", () => {
  const chat: AssistChatMessage[] = [];
  const q = createOpenQuestions();
  const q1 = q.ask(chat, "Q1 first", "2026-12-08T10:00:00.000Z");
  const q2 = q.ask(chat, "Q2 second", "2026-12-08T10:00:00.100Z");
  const q3 = q.ask(chat, "Q3 third", "2026-12-08T10:00:00.200Z");
  assert.equal(q.busy(), true);
  assert.deepEqual(lines(chat, q.busy()), ["owner: Q1 first", "owner: Q2 second [waiting]", "owner: Q3 third [waiting]", "Thinking…"]);

  q.answer(chat, q1, { msg_id: "a1", role: "agent", text: "A1", at: "2026-12-08T10:00:05.000Z" });
  assert.deepEqual(lines(chat, q.busy()), ["owner: Q1 first", "agent: A1", "owner: Q2 second", "owner: Q3 third [waiting]", "Thinking…"]);
  assert.ok(String(q2.at) > "2026-12-08T10:00:05.000Z", "the next question's turn starts after the answer before it");

  q.answer(chat, q2, { msg_id: "a2", role: "agent", text: "A2", at: "2026-12-08T10:00:09.000Z" });
  q.answer(chat, q3, { msg_id: "a3", role: "agent", text: "A3", at: "2026-12-08T10:00:12.000Z" });
  assert.equal(q.busy(), false);
  assert.deepEqual(lines(chat, q.busy()), ["owner: Q1 first", "agent: A1", "owner: Q2 second", "agent: A2", "owner: Q3 third", "agent: A3"]);
});

test("R181 side panel: a poll that sorts the chat keeps a waiting question below the answers", () => {
  const chat: AssistChatMessage[] = [];
  const q = createOpenQuestions();
  const q1 = q.ask(chat, "Q1", "2026-12-08T10:00:00.000Z");
  q.ask(chat, "Q2", "2026-12-08T10:00:00.100Z");
  q.answer(chat, q1, { msg_id: "a1", role: "agent", text: "A1", at: "2026-12-08T10:00:05.000Z" });
  q.ask(chat, "Q3", "2026-12-08T10:00:01.000Z");
  const r = mergeAssistPoll(chat, { messages: [{ msg_id: "ml1", role: "agent", text: "mission step", at: "2026-12-08T10:00:06.000Z", mission_line: true }] });
  assert.ok(r.changed);
  assert.deepEqual(lines(r.messages), ["owner: Q1", "agent: A1", "owner: Q2", "agent: mission step", "owner: Q3 [waiting]"]);
});

test("R181 side panel: a full waiting list (409) marks the line 'not sent: too many waiting', never an unanswered question", () => {
  const chat: AssistChatMessage[] = [];
  const q = createOpenQuestions();
  const q1 = q.ask(chat, "Q9 one too many");
  const marked = q.fail(q1, "E_CONFLICT", "8 messages are already waiting for an answer in this chat. Wait for those answers, then send this again.");
  assert.equal(marked, true, "the panel shows no extra error line");
  assert.equal(q.busy(), false);
  assert.deepEqual(lines(chat), ["owner: Q9 one too many [not sent: too many waiting]"]);
  // any other error is the error line, as before
  const q2 = q.ask(chat, "Q10");
  assert.equal(q.fail(q2, "E_INTERNAL", "boom"), false);
  q.reset();
  assert.equal(q.busy(), false);
});

// One step card per turn, error first: a step is an action line plus the result line(s) that follow it.
const act = (text: string): ChatStepLine => ({ kind: "action", text });
const res = (text: string, ok = true): ChatStepLine => ({ kind: "result", text, ok });
const answerWith = (steps: ChatStepLine[]): AssistChatMessage => ({ msg_id: "a1", role: "agent", text: "Done.", at: "2026-12-16T10:00:00Z", steps });
const openLines = (steps: ChatStepLine[]) =>
  buildChatItems([answerWith(steps)], { thinking: false, openFolds: new Set(["a1"]) })[0]!.steps!.lines.map((l) => l.text);

test("buildChatItems: failed steps come first, each with its action and result lines, the rest in order", () => {
  const steps = [act("open page"), res("page open"), act("click A"), res("trying again"), res("failed: no field e7", false), act("type x"), res("typed"), act("click B"), res("failed: gone", false)];
  const want = ["click A", "trying again", "failed: no field e7", "click B", "failed: gone", "open page", "page open", "type x", "typed"];
  assert.deepEqual(openLines(steps), want);
  const live = buildChatItems([], { thinking: true, liveSteps: steps });
  assert.deepEqual(live[1]!.steps!.lines.map((l) => l.text), want);
  const fine = [act("open page"), res("page open"), act("type x"), res("typed")];
  assert.deepEqual(openLines(fine), fine.map((s) => s.text), "a run without a failure keeps its order");
});

test("buildChatItems: a failed text shows the real error before its leading note", () => {
  assert.deepEqual(openLines([res("failed: (some note; with words) Real error here", false)]), ["failed: Real error here (some note; with words)"]);
});

test("buildChatItems: an unclosed note, or a note with no text after it, is left as it is", () => {
  // paired with a text that must change, so this cannot pass before the reordering exists
  assert.deepEqual(openLines([res("failed: (a note) Boom", false), res("failed: (never closed Real error here", false), res("failed: (only a note)", false)]), [
    "failed: Boom (a note)",
    "failed: (never closed Real error here",
    "failed: (only a note)",
  ]);
});

test("buildChatItems: a folded answer carries just its first failed result line, and none without a failure", () => {
  const folded = (steps: ChatStepLine[]) => buildChatItems([answerWith(steps)], { thinking: false })[0]!.steps!;
  const bad = folded([act("open page"), res("page open"), act("click A"), res("failed: (tried twice) no field e7", false), act("click B"), res("failed: gone", false)]);
  assert.equal(bad.open, false);
  assert.equal(bad.count, 6);
  assert.deepEqual(bad.lines, [{ text: "failed: no field e7 (tried twice)", kind: "result", failed: true }]);
  assert.deepEqual(folded([act("open page"), res("page open")]).lines, []);
});

// The reply-so-far read the side panel polls while a turn runs.
const partialApi = async (): Promise<any> => ((await import("./sidepanel_api.ts")) as any);

test("fetchAssistPartial asks the partial route for the browser screen with since, the ids and the token", async () => {
  const seen: Array<{ url: URL; method: string; auth: string | null }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: new URL(String(input)), method: init?.method ?? "GET", auth: new Headers(init?.headers).get("authorization") });
    return json(200, { active: true, seq: 4, say: "so far" });
  }) as typeof fetch;
  const { fetchAssistPartial } = await partialApi();
  const out = await fetchAssistPartial({ nodeOrigin: "http://127.0.0.1:9", sessionToken: "tok-1", missionId: "m1", sessionId: "s1", since: 3 }, fetchImpl);
  assert.deepEqual(out, { active: true, seq: 4, say: "so far" });
  assert.equal(seen[0]!.method, "GET");
  assert.equal(seen[0]!.url.origin + seen[0]!.url.pathname, "http://127.0.0.1:9/mission/api/assist/partial");
  assert.deepEqual(Object.fromEntries(seen[0]!.url.searchParams), { screen: "browser", since: "3", mission_id: "m1", session_id: "s1" });
  assert.match(seen[0]!.auth ?? "", /tok-1/);

  await fetchAssistPartial({ nodeOrigin: "http://127.0.0.1:9", missionId: null, sessionId: null, since: 0 }, fetchImpl);
  assert.deepEqual(Object.fromEntries(seen[1]!.url.searchParams), { screen: "browser", since: "0" });
});

test("fetchAssistPartial answers null on 404 and 405, and throws on another error", async () => {
  const { fetchAssistPartial } = await partialApi();
  const ask = (status: number) =>
    fetchAssistPartial({ nodeOrigin: "http://127.0.0.1:9", since: 0 }, (async () => json(status, { error: { code: "E_X", message: "nope" } })) as typeof fetch);
  assert.equal(await ask(404), null);
  assert.equal(await ask(405), null);
  await assert.rejects(ask(500));
});
