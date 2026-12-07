// R163 (Kheira v1.0.12, Windows): New chat in the add-on side panel left the old messages. The node could not save its sessions file
// (EPERM), answered 500, and the panel showed the error and kept the old chat. Now New chat always gives the panel a fresh session id
// (kept in storage), and the next history load and message use it, so the old messages are not read again.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchAssistView, getAssistSessionId, sendAssistMessage, setAssistSessionId, startNewChatSession, type StorageLike } from "./sidepanel_api.ts";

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
