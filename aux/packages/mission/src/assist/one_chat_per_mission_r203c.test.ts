// R203-C: one mission, one chat history on every page (Mission, Operate, browser side panel). Routes over a real http server.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { createAssist, type Assist, type AssistMessage, type AssistScreen } from "./assist.ts";
import { handleAssist, type AssistApiDeps } from "./api.ts";
import { createChatActions, type ChatActionHost } from "./chat_actions.ts";

const H = { "content-type": "application/json", "trellis-login": "ana" };
type Msg = { msg_id: string; role: string; text: string; at: string; confirm?: { state: string } };

async function serve(deps: Omit<AssistApiDeps, "owner">) {
  const owner: AssistApiDeps["owner"] = (r) => (r.headers["trellis-login"] ? "human:ana" : null);
  const srv = http.createServer(async (req, res) => {
    const ok = await handleAssist(req, res, { ...deps, owner });
    if (!ok) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const post = async (body: Record<string, unknown>) => {
    const r = await fetch(`${base}/mission/api/assist`, { method: "POST", headers: H, body: JSON.stringify(body) });
    assert.equal(r.status, 200, `POST ${JSON.stringify(body)}`);
    await r.json();
  };
  const hist = async (query: string): Promise<Msg[]> => {
    const r = await fetch(`${base}/mission/api/assist?${query}`, { headers: H });
    assert.equal(r.status, 200, `GET ?${query}`);
    return ((await r.json()) as { messages: Msg[] }).messages;
  };
  const newChat = async (screen: string, mission_id: string): Promise<string> => {
    const r = await fetch(`${base}/mission/api/assist/new`, { method: "POST", headers: H, body: JSON.stringify({ screen, mission_id }) });
    assert.equal(r.status, 200, `New chat on ${screen} for ${mission_id}`);
    const { session_id } = (await r.json()) as { session_id: string };
    assert.ok(session_id, "New chat returns a session_id");
    return session_id;
  };
  return { base, post, hist, newChat, close: () => srv.close() };
}

const realAssist = () => createAssist({ runTurn: async () => '{"say":"ok","patch":null}' });
const ownerTexts = (list: Msg[]) => list.filter((m) => m.role === "owner").map((m) => m.text);
const PAGES = ["mission", "operate", "browser"] as const;
/** The three pages of mission m-A, and the side panel on the selected mission (no mission_id). */
const EVERY_VIEW = [...PAGES.map((p) => `screen=${p}&mission_id=m-A`), "screen=browser"];
const tick = () => new Promise<void>((r) => setTimeout(r, 20));
function tmp(t: { after: (fn: () => void) => void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "assist-r203c-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("R203-C: an owner line typed on Operate shows on every page of that mission, and on no other mission's", async () => {
  let selected = { id: "m-A", name: "A" };
  const s = await serve({ assist: realAssist(), selectedMission: () => selected });
  try {
    await s.post({ screen: "operate", mission_id: "m-A", text: "hello from operate" });
    const pages = (m: string) => [`screen=mission&mission_id=${m}`, `screen=browser&mission_id=${m}`, `screen=operate&mission_id=${m}`];
    // "screen=browser" with no mission_id is the side panel on the selected mission
    for (const q of [...pages("m-A"), "screen=browser"]) {
      assert.deepEqual(ownerTexts(await s.hist(q)), ["hello from operate"], `GET ?${q}`);
    }
    selected = { id: "m-B", name: "B" };
    for (const q of [...pages("m-B"), "screen=browser"]) {
      assert.deepEqual(ownerTexts(await s.hist(q)), [], `GET ?${q} (mission B)`);
    }
  } finally { s.close(); }
});

test("R203-C: lines from Mission, Operate and browser come back on each page, by time, each msg_id once", async () => {
  const line = (msg_id: string, second: number): AssistMessage => ({ msg_id, role: "owner", text: msg_id, at: `2026-12-11T10:00:0${second}.000Z` });
  const lists: Partial<Record<AssistScreen, AssistMessage[]>> = {
    mission: [line("am_mission1", 1), line("am_shared", 4), line("am_mission2", 7)],
    operate: [line("am_operate1", 2), line("am_shared", 4), line("am_operate2", 5)],
    browser: [line("am_browser1", 3), line("am_shared", 4), line("am_browser2", 6)],
  };
  const assist = { history: async (screen: AssistScreen, missionId?: string) => (missionId === "m-A" ? [...(lists[screen] ?? [])] : []) } as unknown as Assist;
  const s = await serve({ assist, selectedMission: () => ({ id: "m-A", name: "A" }) });
  try {
    const want = ["am_mission1", "am_operate1", "am_browser1", "am_shared", "am_operate2", "am_browser2", "am_mission2"];
    for (const q of ["screen=mission&mission_id=m-A", "screen=operate&mission_id=m-A", "screen=browser&mission_id=m-A", "screen=browser"]) {
      assert.deepEqual((await s.hist(q)).map((m) => m.msg_id), want, `GET ?${q}`);
    }
  } finally { s.close(); }
});

test("R203-C: GET with an explicit session_id returns only that session's lines", async () => {
  const s = await serve({ assist: realAssist() });
  try {
    await s.post({ screen: "operate", mission_id: "m-A", session_id: "s-one", text: "in session one" });
    await s.post({ screen: "operate", mission_id: "m-A", text: "operate default chat" });
    await s.post({ screen: "mission", mission_id: "m-A", text: "mission default chat" });
    await s.post({ screen: "browser", mission_id: "m-A", text: "browser default chat" });
    assert.deepEqual(ownerTexts(await s.hist("screen=operate&mission_id=m-A&session_id=s-one")), ["in session one"]);
    assert.deepEqual(await s.hist("screen=operate&mission_id=m-A&session_id=s-empty"), []);
  } finally { s.close(); }
});

test("R203-C: with no mission the chats stay separate, and Team keeps only its own history", async () => {
  const s = await serve({ assist: realAssist(), selectedMission: () => null });
  try {
    await s.post({ screen: "mission", text: "overlord line on mission page" });
    await s.post({ screen: "operate", text: "overlord line on operate page" });
    assert.deepEqual(ownerTexts(await s.hist("screen=operate")), ["overlord line on operate page"]);
    assert.deepEqual(ownerTexts(await s.hist("screen=mission")), ["overlord line on mission page"]);
    assert.deepEqual(ownerTexts(await s.hist("screen=browser")), []);

    await s.post({ screen: "team", mission_id: "m-A", text: "team line" });
    await s.post({ screen: "operate", mission_id: "m-A", text: "operate line" });
    await s.post({ screen: "mission", mission_id: "m-A", text: "mission line" });
    assert.deepEqual(ownerTexts(await s.hist("screen=team&mission_id=m-A")), ["team line"]);
  } finally { s.close(); }
});

test("R203-C: words answered before the model (a confirm card) are part of the mission's one history", async () => {
  const calls: string[] = [];
  const host: ChatActionHost = {
    missions: () => [{ id: "m-A", name: "A", runs: 3, state: "done" }, { id: "m-B", name: "B", runs: 1, state: "done" }],
    delete: async (id) => void calls.push(`delete ${id}`),
    archive: async (id) => void calls.push(`archive ${id}`),
  };
  const prompts: string[] = [];
  const assist = createAssist({ runTurn: async (p) => (prompts.push(p), '{"say":"ok","patch":null}') });
  const s = await serve({ assist, chatActions: createChatActions({ host: () => host }) });
  try {
    await s.post({ screen: "operate", mission_id: "m-A", text: "archive this mission" });
    assert.equal(prompts.length, 0, "answered without the model");
    const onOperate = await s.hist("screen=operate&mission_id=m-A");
    assert.deepEqual(ownerTexts(onOperate), ["archive this mission"]);
    assert.equal(onOperate.filter((m) => m.confirm).length, 1);

    const onMission = await s.hist("screen=mission&mission_id=m-A");
    assert.deepEqual(ownerTexts(onMission), ["archive this mission"]);
    assert.deepEqual(ownerTexts(await s.hist("screen=mission&mission_id=m-B")), []);
    assert.deepEqual(calls, []);
  } finally { s.close(); }
});

test("R203-C: GET without a known screen is 400 'screen is required' and reads no history", async () => {
  let reads = 0;
  const assist = { history: async () => (reads++, []) } as unknown as Assist;
  const s = await serve({ assist, selectedMission: () => ({ id: "m-A", name: "A" }) });
  try {
    for (const q of ["", "?mission_id=m-A", "?screen=bogus", "?screen=bogus&mission_id=m-A", "?screen=", "?screen=&mission_id=m-A"]) {
      const r = await fetch(`${s.base}/mission/api/assist${q}`, { headers: H });
      const body = (await r.json()) as { error?: { code: string; message: string } };
      assert.equal(r.status, 400, `GET ${q}`);
      assert.deepEqual([body.error?.code, body.error?.message], ["E_BAD_REQUEST", "screen is required"], `GET ${q}`);
    }
    assert.equal(reads, 0, "history is never read for them");
  } finally { s.close(); }
});

test("R203-C: GET without a login stays 401", async () => {
  const s = await serve({ assist: realAssist() });
  try {
    for (const q of ["?screen=operate&mission_id=m-A", "?screen=bogus", ""]) {
      assert.equal((await fetch(`${s.base}/mission/api/assist${q}`)).status, 401, `GET ${q}`);
    }
  } finally { s.close(); }
});

test("R203-C: a GET with a mission_id warms only the asked page's session", async () => {
  const warmed: string[] = [];
  const assist = createAssist({ runTurn: async () => '{"say":"ok","patch":null}', warmSession: async (sid) => { warmed.push(sid); } });
  const s = await serve({ assist });
  try {
    await s.hist("screen=operate&mission_id=m-A");
    await tick();
    assert.deepEqual(warmed, ["assist-operate-m-A"]);
  } finally { s.close(); }
});

test("R203-C: through the node's history wrapper a GET still warms one session and shows the other pages' lines", async (t) => {
  const stateDir = tmp(t);
  // the lines are written by an earlier process: a turn marks its own session warm, which would hide a second warm
  const seed = await serve({ assist: createAssist({ stateDir, runTurn: async () => '{"say":"ok","patch":null}' }) });
  try {
    for (const page of PAGES) await seed.post({ screen: page, mission_id: "m-A", text: `line on ${page}` });
  } finally { seed.close(); }

  const warmed: string[] = [];
  const base = createAssist({ stateDir, runTurn: async () => '{"say":"ok","patch":null}', warmSession: async (sid) => { warmed.push(sid); } });
  // shaped like aux-node wire_ui_overlord.ts: a copy of the engine with its own history()
  const wrapped: Assist = { ...base, history: (screen, mission, session) => base.history(screen, mission, session) };
  const s = await serve({ assist: wrapped });
  try {
    const list = await s.hist("screen=operate&mission_id=m-A");
    assert.deepEqual(ownerTexts(list).sort(), ["line on browser", "line on mission", "line on operate"]);
    await tick();
    assert.deepEqual(warmed, ["assist-operate-m-A"]);
  } finally { s.close(); }
});

for (const pressed of PAGES) {
  test(`R203-C: New chat on the ${pressed} page resets that mission's chat on all three pages, and nothing else`, async () => {
    const s = await serve({ assist: realAssist(), selectedMission: () => ({ id: "m-A", name: "A" }) });
    try {
      for (const page of PAGES) await s.post({ screen: page, mission_id: "m-A", text: `old line on ${page}` });
      await s.post({ screen: "operate", mission_id: "m-B", text: "mission B line" });
      await s.post({ screen: "operate", text: "no mission line" });
      await s.post({ screen: "team", mission_id: "m-A", text: "team line" });

      await s.newChat(pressed, "m-A");

      for (const q of EVERY_VIEW) {
        const list = await s.hist(q);
        assert.deepEqual(ownerTexts(list), [], `GET ?${q}`);
        assert.equal(list.length, 1, `GET ?${q}: only the New chat line, got ${JSON.stringify(list.map((m) => m.text))}`);
        assert.equal(list[0]!.role, "agent", `GET ?${q}`);
        assert.ok(list[0]!.text.startsWith("New chat started"), `GET ?${q}: ${list[0]!.text}`);
      }
      assert.deepEqual(ownerTexts(await s.hist("screen=operate&mission_id=m-B")), ["mission B line"]);
      // "screen=operate" with no mission_id is the Overlord chat of the Operate page
      assert.deepEqual(ownerTexts(await s.hist("screen=operate")), ["no mission line"]);
      assert.deepEqual(ownerTexts(await s.hist("screen=team&mission_id=m-A")), ["team line"]);
    } finally { s.close(); }
  });
}

test("R203-C: after New chat the page that pressed it, holding the returned session_id, stays on the mission's one chat", async () => {
  const s = await serve({ assist: realAssist() });
  try {
    const sid = await s.newChat("operate", "m-A");
    await s.post({ screen: "mission", mission_id: "m-A", text: "typed on mission" });
    assert.deepEqual(ownerTexts(await s.hist(`screen=operate&mission_id=m-A&session_id=${sid}`)), ["typed on mission"]);
    await s.post({ screen: "operate", mission_id: "m-A", session_id: sid, text: "typed on operate" });
    assert.deepEqual(ownerTexts(await s.hist("screen=mission&mission_id=m-A")), ["typed on mission", "typed on operate"]);
  } finally { s.close(); }
});

test("R203-C: a page holding an older New chat session_id follows a later reset", async () => {
  const s = await serve({ assist: realAssist() });
  try {
    const sid1 = await s.newChat("browser", "m-A");
    await s.post({ screen: "browser", mission_id: "m-A", session_id: sid1, text: "old side panel line" });
    await s.newChat("mission", "m-A");
    const held = `screen=browser&mission_id=m-A&session_id=${sid1}`;
    assert.ok(!ownerTexts(await s.hist(held)).includes("old side panel line"), "the line from before the reset is gone");
    await s.post({ screen: "browser", mission_id: "m-A", session_id: sid1, text: "after reset" });
    assert.deepEqual(ownerTexts(await s.hist("screen=mission&mission_id=m-A")), ["after reset"]);
    assert.deepEqual(ownerTexts(await s.hist(held)), ["after reset"]);
  } finally { s.close(); }
});

test("R203-C: a page holding the default session_id from before New chat follows the reset", async () => {
  const s = await serve({ assist: realAssist() });
  try {
    await s.post({ screen: "operate", mission_id: "m-A", session_id: "assist-operate-m-A", text: "old operate line" });
    await s.newChat("mission", "m-A");
    const held = "screen=operate&mission_id=m-A&session_id=assist-operate-m-A";
    assert.ok(!ownerTexts(await s.hist(held)).includes("old operate line"), "the line from before the reset is gone");
    await s.post({ screen: "operate", mission_id: "m-A", session_id: "assist-operate-m-A", text: "after reset" });
    assert.deepEqual(ownerTexts(await s.hist("screen=mission&mission_id=m-A")), ["after reset"]);
    assert.deepEqual(ownerTexts(await s.hist(held)), ["after reset"]);
  } finally { s.close(); }
});

for (const pressed of PAGES) {
  test(`R203-C: a confirm card typed before New chat on the ${pressed} page is gone from every page`, async () => {
    const host: ChatActionHost = {
      missions: () => [{ id: "m-A", name: "A", runs: 3, state: "done" }],
      delete: async () => undefined,
      archive: async () => undefined,
    };
    const s = await serve({ assist: realAssist(), chatActions: createChatActions({ host: () => host }), selectedMission: () => ({ id: "m-A", name: "A" }) });
    try {
      await s.post({ screen: "operate", mission_id: "m-A", text: "archive this mission" });
      assert.deepEqual(ownerTexts(await s.hist("screen=operate&mission_id=m-A")), ["archive this mission"]);
      await s.newChat(pressed, "m-A");
      for (const q of EVERY_VIEW) {
        const list = await s.hist(q);
        assert.deepEqual(ownerTexts(list), [], `GET ?${q}`);
        assert.equal(list.filter((m) => m.confirm).length, 0, `GET ?${q}: no confirm card`);
      }
    } finally { s.close(); }
  });
}

test("R203-C: the reset of the mission's three pages survives a restart", async (t) => {
  const stateDir = tmp(t);
  const start = () => serve({ assist: createAssist({ stateDir, runTurn: async () => '{"say":"ok","patch":null}' }), selectedMission: () => ({ id: "m-A", name: "A" }) });
  const first = await start();
  try {
    await first.post({ screen: "operate", mission_id: "m-A", text: "before restart" });
    await first.newChat("mission", "m-A");
  } finally { first.close(); }
  const second = await start();
  try {
    for (const q of [...EVERY_VIEW, "screen=operate&mission_id=m-A&session_id=assist-operate-m-A"]) {
      assert.deepEqual(ownerTexts(await second.hist(q)), [], `GET ?${q}`);
    }
  } finally { second.close(); }
});
