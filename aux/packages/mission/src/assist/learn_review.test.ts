// R75-3: the review card's page route, on a real http server and the real LearnOpsService (fake page fetch).
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { LearnOpsService, type StoppedSession } from "../learn/ops_review.ts";
import { handleLearnReviewHttp } from "./learn_review.ts";

const APP = { name: "Flight board", origin: "https://flights.example.test" };
const stopped: StoppedSession = {
  session_id: "la-1",
  pane_id: "p1",
  app: APP,
  reason: "owner",
  steps: [],
  calls: [
    { n: 1, t: 1, method: "GET", url: `${APP.origin}/api/search?q=a`, host: "flights.example.test", path: "/api/search", write: false, status: 200, request: {}, response: { body: JSON.stringify({ items: [{ n: 1 }] }) } },
    { n: 2, t: 2, method: "GET", url: `${APP.origin}/api/search?q=b`, host: "flights.example.test", path: "/api/search", write: false, status: 200, request: {}, response: { body: JSON.stringify({ items: [{ n: 2 }] }) } },
  ],
};

async function rig() {
  const proposed: unknown[] = [];
  const svc = new LearnOpsService({
    ports: {
      page: () => ({
        send: async () => ({ result: { value: { ok: true, status: 200, type: "application/json", url: "", redirected: false, truncated: false, text: JSON.stringify({ items: [{ n: 3 }] }) } } }),
      }),
      propose: async (c) => (proposed.push(c), { ok: true, message: "Sent for the usual check.", via: "change_proposal" as const }),
      audit: () => {},
    },
    sleep: async () => {},
    newId: () => "rv1",
  });
  await svc.begin(stopped);
  const server = http.createServer((req, res) => {
    void handleLearnReviewHttp(svc, req, res).then((h) => {
      if (!h) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = async (body: unknown) => {
    const r = await fetch(`${base}/mission/api/assist/learn-review`, { method: "POST", body: JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as Record<string, any> };
  };
  return { svc, proposed, base, post, close: () => server.close() };
}

test("the card is listed as a chat message; Keep, Rename, Save go through the route", async () => {
  const t = await rig();
  try {
    const list = (await (await fetch(`${t.base}/mission/api/assist/learn-reviews`)).json()) as { messages: Array<{ msg_id: string; role: string; text: string; review: { ops: Array<{ id: string; title: string; verify: { state: string }; choice: unknown }> } }> };
    assert.equal(list.messages.length, 1);
    const m = list.messages[0]!;
    assert.equal(m.role, "agent");
    assert.match(m.text, /^I found 1 thing I can look up in Flight board/);
    assert.equal(m.review.ops[0]!.title, "Search items (search text)", m.review.ops[0]!.title);
    assert.equal(m.review.ops[0]!.verify.state, "works");
    assert.equal(JSON.stringify(m).includes("/api/search"), false, "no address on the card");
    const opId = m.review.ops[0]!.id;

    assert.equal((await t.post({ review_id: "rv1", action: "save" })).status, 400, "Save before Keep");
    const rn = await t.post({ review_id: "rv1", op_id: opId, action: "rename", name: "Find a flight (flight text)" });
    assert.equal(rn.status, 200);
    const newId = rn.json.review.ops[0].id as string;
    assert.equal(newId, "find-a-flight");
    assert.equal((await t.post({ review_id: "rv1", op_id: newId, action: "keep" })).json.review.ops[0].choice, "keep");
    const saved = await t.post({ review_id: "rv1", action: "save" });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.review.state, "saved");
    assert.equal(t.proposed.length, 1);
    assert.equal((await t.post({ review_id: "rv1", op_id: newId, action: "drop" })).status, 409, "a saved review is final");
    assert.equal((await t.post({ review_id: "nope", action: "save" })).status, 404);
    assert.equal((await t.post({ action: "save" })).status, 400);
    assert.equal((await fetch(`${t.base}/mission/api/other`)).status, 404, "other routes are not this one's");
  } finally {
    t.close();
  }
});
