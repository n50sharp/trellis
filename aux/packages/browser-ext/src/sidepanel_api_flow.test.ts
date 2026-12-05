// D89 (Kheira v1.0.4): the side panel "Learn on this tab" -> Watch/Learn against a fake node that answers like the v1.0.3
// node routes (mission/src/browserext/http.ts learn/*, wired by aux-node/src/wire_learn.ts): one approval, start, record,
// stop, save. Also the refusals: each one must reach the owner as a plain reason.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { decideChatApproval, fetchLearnStatus, startWatchLearn, stopWatchLearn, formatWatchLearnTimer, type ExtLearnStatus } from "./sidepanel_api.ts";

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
          // ONE approval for the watch and the data capture together (R106)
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
