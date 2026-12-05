// R123 (Kheira v1.0.7): chat commands /new /stop /steer /btw typed at the start of a chat message, the "/" list, and that
// commands never wait behind a running turn. Run for the overlord-style mount (operate + missionId) and the minion page (operate).
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { CHAT_COMMANDS, mountAssist, parseChatCommand } from "./assist-panel.mjs";

function makeHost() {
  const doc = new FakeDocument();
  const host = doc.createElement("aside");
  host.id = "assist-panel";
  doc.body.append(host);
  return { doc, host };
}

async function waitFor(fn, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** A fake agent endpoint. POST /assist stays pending until releaseTurn(); everything else answers at once. */
function agent() {
  const s = { posts: [], commands: [], news: 0, turnPending: false, log: [], commandReply: null };
  let release;
  const turn = new Promise((r) => { release = r; });
  s.releaseTurn = () => release();
  s.fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
    if (method === "GET" && url.startsWith("/mission/api/assist?")) return reply(200, { messages: s.log.slice() });
    if (method === "POST" && url === "/mission/api/assist") {
      const body = JSON.parse(init.body);
      s.posts.push(body);
      if (body.text === "long task") {
        s.turnPending = true;
        await turn;
        s.turnPending = false;
        return reply(200, { msg_id: "a-long", say: "long task done" });
      }
      return reply(200, { msg_id: `a-${s.posts.length}`, say: `echo ${body.text}` });
    }
    if (method === "POST" && url === "/mission/api/assist/command") {
      const body = JSON.parse(init.body);
      s.commands.push(body);
      if (s.commandReply) return s.commandReply(body, reply);
      if (body.command === "btw") return reply(200, { msg_id: `c-${s.commands.length}`, say: "side answer", side: true });
      if (body.command === "steer") return reply(200, { msg_id: `c-${s.commands.length}`, say: `steering: ${body.text}` });
      return reply(200, { msg_id: `c-${s.commands.length}`, say: "Stopped." });
    }
    if (method === "POST" && url === "/mission/api/assist/new") {
      s.news += 1;
      return reply(200, { session_id: `s-${s.news}` });
    }
    return reply(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  };
  return s;
}

const MOUNTS = [
  { label: "overlord (operate + missionId)", opts: { screen: "operate", missionId: "m1" }, mission: "m1" },
  { label: "minion page (operate)", opts: { screen: "operate" }, mission: undefined },
];

async function mount(m) {
  const a = agent();
  const { doc, host } = makeHost();
  const panel = mountAssist(host, { ...m.opts, fetch: a.fetch, doc, pollMs: 0 });
  await panel.ready;
  const input = host.querySelector("textarea") ?? host.querySelector("input[type=text]") ?? host.querySelector("input");
  assert.ok(input, "chat input found");
  const type = (text) => {
    input.value = text;
    input.dispatch("input");
  };
  const submit = async (text) => {
    type(text);
    host.querySelector("form").dispatch("submit");
    await new Promise((r) => setTimeout(r, 5));
  };
  const lines = (sel) => host.querySelectorAll(sel).map((e) => e.textContent);
  return { a, host, panel, input, type, submit, lines };
}

test("parseChatCommand", () => {
  assert.deepEqual(parseChatCommand("/stop"), { name: "stop", arg: "" });
  assert.deepEqual(parseChatCommand("/STEER use blue"), { name: "steer", arg: "use blue" });
  assert.deepEqual(parseChatCommand("  /btw what now?  "), { name: "btw", arg: "what now?" });
  assert.deepEqual(parseChatCommand("/new"), { name: "new", arg: "" });
  assert.equal(parseChatCommand("/foo"), null);
  assert.equal(parseChatCommand("/foo bar"), null);
  assert.equal(parseChatCommand("hello /stop"), null);
  assert.equal(parseChatCommand(""), null);
  assert.equal(parseChatCommand(undefined), null);
});

test("CHAT_COMMANDS lists new, stop, steer, btw, verbose each with a plain line", () => {
  assert.deepEqual(CHAT_COMMANDS.map((c) => c.name), ["new", "stop", "steer", "btw", "verbose"]);
  for (const c of CHAT_COMMANDS) {
    assert.ok(c.usage.startsWith(`/${c.name}`));
    assert.ok(c.line.length > 10);
  }
});

for (const m of MOUNTS) {
  test(`${m.label}: typing "/" shows the five commands, "/s" shows stop and steer`, async () => {
    const t = await mount(m);
    try {
      t.type("/");
      const list = t.host.querySelector(".assist-slash-list");
      assert.ok(list);
      assert.equal(list.hidden, false);
      const items = list.querySelectorAll("li");
      assert.equal(items.length, 5);
      for (const [i, c] of CHAT_COMMANDS.entries()) {
        assert.ok(items[i].textContent.includes(c.usage));
        assert.ok(items[i].textContent.includes(c.line));
      }
      t.type("/s");
      const some = list.querySelectorAll("li").map((li) => li.textContent);
      assert.equal(some.length, 2);
      assert.match(some[0], /\/stop/);
      assert.match(some[1], /\/steer/);
      t.type("hello");
      assert.equal(list.hidden, true);
      t.type("/zzz");
      assert.equal(list.hidden, true);
    } finally {
      t.panel.close();
    }
  });

  test(`${m.label}: /stop, /steer, /btw go to /assist/command while a plain turn is still pending`, async () => {
    const t = await mount(m);
    try {
      await t.submit("long task");
      await waitFor(() => t.a.turnPending);
      assert.equal(t.a.posts.length, 1);

      await t.submit("/stop");
      await waitFor(() => t.a.commands.length === 1);
      assert.equal(t.a.turnPending, true, "plain POST /assist still unresolved");
      assert.deepEqual(t.a.commands[0], { screen: "operate", command: "stop", text: "", ...(m.mission ? { mission_id: m.mission } : {}) });

      await t.submit("/steer use the blue one");
      await waitFor(() => t.a.commands.length === 2);
      assert.equal(t.a.turnPending, true);
      assert.equal(t.a.commands[1].command, "steer");
      assert.equal(t.a.commands[1].text, "use the blue one");
      assert.equal(t.a.commands[1].screen, "operate");
      assert.equal(t.a.commands[1].mission_id, m.mission);
      await waitFor(() => /steering: use the blue one/.test(t.host.textContent));
      assert.equal(t.host.textContent.includes("/steer use the blue one"), false, "steer shows only the steering line");

      await t.submit("/btw how far along?");
      await waitFor(() => t.a.commands.length === 3);
      assert.equal(t.a.turnPending, true);
      assert.equal(t.a.commands[2].command, "btw");
      assert.equal(t.a.commands[2].text, "how far along?");
      await waitFor(() => /side answer/.test(t.host.textContent));
      const side = t.host.querySelectorAll(".assist-msg-side");
      assert.equal(side.length, 2, "owner line and answer are both side notes");
      assert.ok(side.some((e) => /\/btw how far along\?/.test(e.textContent)));
      const answer = side.find((e) => /side answer/.test(e.textContent));
      assert.ok(answer.querySelector(".assist-msg-side-tag"));
      assert.equal(answer.querySelector(".assist-msg-side-tag").textContent, "side note");
      assert.equal(t.a.posts.length, 1, "no command went out as a normal message");

      t.a.releaseTurn();
      await waitFor(() => /long task done/.test(t.host.textContent));
    } finally {
      t.a.releaseTurn();
      t.panel.close();
    }
  });

  test(`${m.label}: /stop alone shows the owner line then the answer`, async () => {
    const t = await mount(m);
    try {
      await t.submit("/stop");
      await waitFor(() => /Stopped\./.test(t.host.textContent));
      assert.equal(t.a.commands.length, 1);
      assert.equal(t.host.querySelectorAll(".assist-msg-side").length, 0);
      assert.equal(t.input.value, "");
    } finally {
      t.panel.close();
    }
  });

  test(`${m.label}: /new calls /assist/new, also while a turn is pending`, async () => {
    const t = await mount(m);
    try {
      await t.submit("long task");
      await waitFor(() => t.a.turnPending);
      await t.submit("/new");
      await waitFor(() => t.a.news === 1);
      assert.equal(t.a.commands.length, 0, "/new is not sent to /assist/command");
      assert.equal(t.a.posts.length, 1);
      assert.equal(t.a.turnPending, true);
    } finally {
      t.a.releaseTurn();
      t.panel.close();
    }
  });

  test(`${m.label}: an unknown /foo bar is sent as normal text`, async () => {
    const t = await mount(m);
    try {
      await t.submit("/foo bar");
      await waitFor(() => t.a.posts.length === 1);
      assert.equal(t.a.posts[0].text, "/foo bar");
      assert.equal(t.a.commands.length, 0);
      await waitFor(() => /echo \/foo bar/.test(t.host.textContent));
    } finally {
      t.panel.close();
    }
  });

  test(`${m.label}: /steer and /btw with no text show the usage and send nothing`, async () => {
    const t = await mount(m);
    try {
      await t.submit("/steer");
      await waitFor(() => /Type \/steer and then/.test(t.host.textContent));
      await t.submit("/btw");
      await waitFor(() => /Type \/btw and then/.test(t.host.textContent));
      assert.equal(t.a.commands.length, 0);
      assert.equal(t.a.posts.length, 0);
    } finally {
      t.panel.close();
    }
  });

  test(`${m.label}: a failed command shows the server message`, async () => {
    const t = await mount(m);
    try {
      t.a.commandReply = (_b, reply) => reply(409, { error: { code: "E_X", message: "nothing is running" } });
      await t.submit("/stop");
      await waitFor(() => /nothing is running/.test(t.host.textContent));
    } finally {
      t.panel.close();
    }
  });
}
