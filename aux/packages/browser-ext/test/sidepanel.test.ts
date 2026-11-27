import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sendAssistMessage, fetchAssistHistory, fetchAssistView, missionLabel, requestNodeHostPermission } from "../src/index.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sidepanelHtmlPath = path.resolve(__dirname, "../static/sidepanel.html");

test("sidepanel.html title is Trellis Browser Extension Beta", () => {
  const html = fs.readFileSync(sidepanelHtmlPath, "utf8");
  assert.match(html, /<title>Trellis Browser Extension Beta<\/title>/);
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

test("side panel shows the heading Trellis Browser Extension Beta", () => {
  const html = fs.readFileSync(path.join(__dirname, "../static/sidepanel.html"), "utf8");
  assert.match(html, /<h1 class="sp-title">Trellis Browser Extension Beta<\/h1>/);
});

test("sidepanel.ts reads chrome.runtime.getManifest().version to set title and heading with version", () => {
  const src = fs.readFileSync(path.join(__dirname, "../src/sidepanel.ts"), "utf8");
  assert.match(src, /chrome\??\.runtime\??\.getManifest\??\.\(\)/);
  assert.match(src, /Trellis Browser Extension Beta v/);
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
