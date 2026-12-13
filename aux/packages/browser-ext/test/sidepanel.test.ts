import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sendAssistMessage, fetchAssistHistory, fetchAssistView, missionLabel, pollAssistMission, requestNodeHostPermission, getAssistSessionId, resetAssistSessionId } from "../src/index.ts";
import { decideChatApproval, fetchLearnStatus, startNewAssistChat, startWatchLearn } from "../src/sidepanel_api.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sidepanelHtmlPath = path.resolve(__dirname, "../static/sidepanel.html");

test("sidepanel.html title is Kheira Browser Extension Beta", () => {
  const html = fs.readFileSync(sidepanelHtmlPath, "utf8");
  assert.match(html, /<title>Kheira Browser Extension Beta<\/title>/);
});

test("sendAssistMessage sends screen:'browser' and context:{attached_tabs, active_tab}", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify({ msg_id: "m1", say: "Done", patch: null }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const reply = await sendAssistMessage(
    {
      nodeOrigin: "https://ryzen:4443",
      sessionToken: "tok_1",
      text: "Check my inbox",
      context: {
        attached_tabs: [{ tab_id: 5, title: "Inbox", url: "https://mail.example/" }],
        active_tab: { tab_id: 5, title: "Inbox", url: "https://mail.example/" },
      },
    },
    fakeFetch as typeof fetch,
  );

  assert.equal(reply.say, "Done");
  assert.equal(calls[0].url, "https://ryzen:4443/mission/api/assist");
  assert.equal(calls[0].init.method, "POST");
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers.Authorization, "Bearer tok_1");
  const body = JSON.parse(String(calls[0].init.body));
  assert.equal(body.screen, "browser");
  assert.equal(body.text, "Check my inbox");
  assert.deepEqual(body.context.attached_tabs, [{ tab_id: 5, title: "Inbox", url: "https://mail.example/" }]);
  assert.deepEqual(body.context.active_tab, { tab_id: 5, title: "Inbox", url: "https://mail.example/" });
});

test("fetchAssistHistory GETs /mission/api/assist?screen=browser", async () => {
  const calls: string[] = [];
  const fakeFetch = async (url: string | URL | Request) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ messages: [{ msg_id: "1", role: "agent", text: "Hi", at: "" }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const msgs = await fetchAssistHistory(
    { nodeOrigin: "https://ryzen:4443", sessionToken: "tok_1" },
    fakeFetch as typeof fetch,
  );
  assert.equal(calls[0], "https://ryzen:4443/mission/api/assist?screen=browser");
  assert.equal(msgs.length, 1);
});

test("requestNodeHostPermission requests only the paired node origin", async () => {
  const requested: Array<{ origins: string[] }> = [];
  const fakePerms = {
    async contains() {
      return false;
    },
    async request(p: { origins: string[] }) {
      requested.push(p);
      return true;
    },
  };

  const granted = await requestNodeHostPermission("https://ryzen:4443", fakePerms);
  assert.equal(granted, true);
  assert.deepEqual(requested, [{ origins: ["https://ryzen:4443/*"] }]);
});

test("side panel shows the heading Kheira Browser Extension Beta", () => {
  const html = fs.readFileSync(path.join(__dirname, "../static/sidepanel.html"), "utf8");
  assert.match(html, /<h1 class="sp-title">Kheira Browser Extension Beta<\/h1>/);
});

test("sidepanel.ts reads chrome.runtime.getManifest().version to set title and heading with version", () => {
  const src = fs.readFileSync(path.join(__dirname, "../src/sidepanel.ts"), "utf8");
  assert.match(src, /chrome\??\.runtime\??\.getManifest\??\.\(\)/);
  assert.match(src, /Kheira Browser Extension Beta v/);
});

test("side panel chat carries the mission id; history says which mission; label reads Mission: <name> or No mission selected", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const body = init?.method === "POST" ? { msg_id: "m1", say: "ok", patch: null, mission: { id: "m1" } } : { messages: [], mission: { id: "m1", name: "Inbox cleanup" } };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  const view = await fetchAssistView({ nodeOrigin: "https://ryzen:4443", sessionToken: "t" }, fakeFetch as typeof fetch);
  assert.deepEqual(view.mission, { id: "m1", name: "Inbox cleanup" });
  assert.equal(missionLabel(view.mission), "Mission: Inbox cleanup");
  assert.equal(missionLabel(null), "No mission selected");
  await sendAssistMessage(
    { nodeOrigin: "https://ryzen:4443", sessionToken: "t", text: "hi", missionId: view.mission!.id, context: { attached_tabs: [], active_tab: null } },
    fakeFetch as typeof fetch,
  );
  assert.equal(JSON.parse(String(calls[1].init.body)).mission_id, "m1");
  await sendAssistMessage({ nodeOrigin: "https://ryzen:4443", sessionToken: "t", text: "hi", context: { attached_tabs: [], active_tab: null } }, fakeFetch as typeof fetch);
  assert.equal("mission_id" in JSON.parse(String(calls[2].init.body)), false); // no mission selected: as today
});

test("sidepanel session_id: reload keeps it, New chat changes it, mission switch changes it, and API sends it", async () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
  };
  assert.equal(getAssistSessionId(storage, "m1"), null);
  const s1 = resetAssistSessionId(storage, "m1");
  assert.match(s1, /^assist-browser-m1-/);
  // Reload keeps it
  assert.equal(getAssistSessionId(storage, "m1"), s1);
  // Mission switch changes it, switching back restores it
  assert.equal(getAssistSessionId(storage, "m2"), null);
  const s2 = resetAssistSessionId(storage, "m2");
  assert.notEqual(s2, s1);
  assert.equal(getAssistSessionId(storage, "m1"), s1);

  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const body = init?.method === "POST" ? { msg_id: "m1", say: "ok", patch: null } : { messages: [], mission: { id: "m1" } };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  await fetchAssistView({ nodeOrigin: "https://ryzen:4443", sessionToken: "t", missionId: "m1", sessionId: s1 }, fakeFetch as typeof fetch);
  assert.match(calls[0].url, new RegExp(`session_id=${s1}`));
  await sendAssistMessage({ nodeOrigin: "https://ryzen:4443", sessionToken: "t", text: "hi", missionId: "m1", sessionId: s1, context: { attached_tabs: [], active_tab: null } }, fakeFetch as typeof fetch);
  assert.equal(JSON.parse(String(calls[1].init.body)).session_id, s1);
});

test("pollAssistMission keeps selected mission across polls without flickering to null when handleAssist omits mission on mission_id queries", async () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
  };
  const s1 = resetAssistSessionId(storage, "m1");
  const s2 = resetAssistSessionId(storage, "m2");
  let selected: { id: string; name: string } | null = { id: "m1", name: "Inbox cleanup" };
  const calls: string[] = [];
  const fakeFetch = async (url: string | URL | Request) => {
    const u = new URL(String(url));
    calls.push(u.search);
    const asked = u.searchParams.get("mission_id");
    const sid = u.searchParams.get("session_id");
    // Mirrors handleAssist: GET with mission_id returns mission: null.
    const mission = asked ? null : selected;
    const messages = sid === s2 ? [{ msg_id: "2", role: "agent", text: "From m2", at: "" }] : [];
    return new Response(JSON.stringify({ messages, mission }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  // Same mission selected: no change, no flicker to null, no extra history fetch.
  const poll1 = await pollAssistMission(
    { nodeOrigin: "https://ryzen:4443", sessionToken: "t", currentMission: { id: "m1", name: "Inbox cleanup" }, storage },
    fakeFetch as typeof fetch,
  );
  assert.equal(poll1.changed, false);
  assert.deepEqual(poll1.mission, { id: "m1", name: "Inbox cleanup" });
  assert.equal(calls.length, 1);

  // Switch selected mission on node to m2: detects change, fetches m2's session history, and keeps mission m2.
  selected = { id: "m2", name: "Triage" };
  const poll2 = await pollAssistMission(
    { nodeOrigin: "https://ryzen:4443", sessionToken: "t", currentMission: poll1.mission, storage },
    fakeFetch as typeof fetch,
  );
  assert.equal(poll2.changed, true);
  assert.deepEqual(poll2.mission, { id: "m2", name: "Triage" });
  assert.equal(poll2.messages?.[0]?.text, "From m2");
  assert.equal(calls.length, 3);
  assert.match(calls[2], new RegExp(`mission_id=m2.*session_id=${s2}|session_id=${s2}.*mission_id=m2`));
});

test("startNewAssistChat returns supported:false on 404 and session_id on 200", async () => {
  const notFound = await startNewAssistChat(
    { nodeOrigin: "https://minion:4443", sessionToken: "t" },
    async () => new Response(JSON.stringify({ error: { code: "E_NOT_FOUND", message: "not found" } }), { status: 404 }),
  );
  assert.deepEqual(notFound, { supported: false });

  const ok = await startNewAssistChat(
    { nodeOrigin: "https://ryzen:4443", sessionToken: "t", missionId: "m1" },
    async () => new Response(JSON.stringify({ session_id: "assist-browser-m1-new" }), { status: 200 }),
  );
  assert.deepEqual(ok, { supported: true, session_id: "assist-browser-m1-new" });
});

function createSingleApprovalServer() {
  let seq = 0;
  const pending: Array<{ id: string; what: string; resolve: (d: "approve" | "deny") => void }> = [];

  function createSeparateApproval(what: string): Promise<"approve" | "deny"> {
    const id = `ap-${++seq}`;
    return new Promise<"approve" | "deny">((resolve) => {
      pending.push({ id, what, resolve });
    });
  }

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

      if (req.method === "GET" && url.pathname === "/mission/api/browser/learn/status") {
        send(200, {
          attached: true,
          pane_id: "x-11",
          mode: "advisor",
          api: { learning: false, session: null },
          rec: { recording: false, session: null },
          approvals: pending.map((p) => ({ id: p.id, what: p.what })),
        });
        return;
      }

      if (req.method === "GET" && url.pathname === "/mission/api/assist") {
        send(200, {
          messages: pending.map((p) => ({
            msg_id: `apr-${p.id}`,
            role: "agent",
            text: `I need your approval to do this: ${p.what}`,
            at: "2026-12-05T10:00:00.000Z",
            approval: { request_id: p.id, state: "pending", summary: p.what },
          })),
          working: pending.length > 0,
          mission: null,
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/mission/api/assist/approval") {
        const id = String(body.request_id ?? "");
        const decision = body.decision === "approve" ? "approve" : "deny";
        const idx = pending.findIndex((p) => p.id === id);
        if (idx < 0) {
          send(404, { error: { code: "E_NOT_FOUND", message: "approval not found" } });
          return;
        }
        const [cur] = pending.splice(idx, 1);
        cur!.resolve(decision);
        send(200, { request_id: id, state: decision === "approve" ? "approved" : "denied", decided_by: "owner" });
        return;
      }

      if (req.method === "POST" && url.pathname === "/mission/api/browser/learn/watch/start") {
        void createSeparateApproval(
          "Watch your steps and record this app's data calls on Inbox, ryzen, for up to 10 minutes.",
        ).then((d) => {
          if (d === "approve") {
            send(200, {
              rec: { session: { id: "lr-1", name: body.name, state: "recording", steps: 0, secrets: 0 } },
              api: { session: { id: "la-1", pane_id: "x-11", state: "learning" } },
            });
          } else {
            send(403, { error: { code: "E_DENIED", message: "the owner did not approve watching and learning this tab; nothing was recorded" } });
          }
        });
        return;
      }

      send(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
    });
  });

  return server;
}

async function waitForApproval(nodeOrigin: string, tabId: number) {
  for (let i = 0; i < 50; i++) {
    const st = await fetchLearnStatus({ nodeOrigin, tabId });
    if (st.approvals && st.approvals.length > 0) return st;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out waiting for pending approval");
}

test("R106: startWatchLearn waits on single approval; approve resolves both, deny rejects both", async () => {
  const server = createSingleApprovalServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const nodeOrigin = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Approve flow
    const approveP = startWatchLearn({ nodeOrigin, tabId: 11, name: "Check inbox", appName: "Inbox" });
    const st1 = await waitForApproval(nodeOrigin, 11);
    assert.equal(st1.approvals?.length, 1);
    const v1 = await fetchAssistView({ nodeOrigin });
    assert.equal(v1.messages.length, 1);
    await decideChatApproval({ nodeOrigin, requestId: v1.messages[0]!.approval!.request_id, decision: "approve" });
    const res1 = await approveP;
    assert.equal(res1.recOk, true);
    assert.equal(res1.apiOk, true);
    assert.equal(res1.error, "");

    // 2. Deny flow
    const denyP = startWatchLearn({ nodeOrigin, tabId: 11, name: "Check inbox", appName: "Inbox" });
    const st2 = await waitForApproval(nodeOrigin, 11);
    assert.equal(st2.approvals?.length, 1);
    const v2 = await fetchAssistView({ nodeOrigin });
    assert.equal(v2.messages.length, 1);
    await decideChatApproval({ nodeOrigin, requestId: v2.messages[0]!.approval!.request_id, decision: "deny" });
    const res2 = await denyP;
    assert.equal(res2.recOk, false);
    assert.equal(res2.apiOk, false);
    assert.ok(res2.error.length > 0);
    assert.match(res2.error, /approv|did not approve/i);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
