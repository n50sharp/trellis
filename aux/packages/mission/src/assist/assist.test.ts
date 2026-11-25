// T197: assist service with a scripted runTurn.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createAssist, NO_MODEL } from "./assist.ts";

function scripted(replies: string[]) {
  const prompts: string[] = [];
  const opts: Array<{ session_id: string; profile: string }> = [];
  return { prompts, opts, runTurn: async (p: string, o: { session_id: string; profile: string }) => (prompts.push(p), opts.push(o), replies.shift() ?? "") };
}
const now = () => new Date("2026-11-25T10:00:00Z");

test("plain answer", async () => {
  const s = scripted([JSON.stringify({ say: "hello", patch: null })]);
  const a = createAssist({ runTurn: s.runTurn, now });
  const r = await a.ask({ screen: "mission", text: "hi", form: { objective: "x" } });
  assert.equal(r.say, "hello");
  assert.equal(r.patch, null);
  assert.equal(s.opts[0]!.session_id, "assist-mission");
  assert.equal(s.opts[0]!.profile, "overlord-assist");
  assert.match(s.prompts[0]!, /"objective":"x"/);
});

test("patch validated, unknown field dropped", async () => {
  const s = scripted([JSON.stringify({ say: "ok", patch: { objective: "Do it", evil: 1, roles: [{ name: "a", does: "b" }, { name: 3 }], systems: ["https://app.example.test"] } })]);
  const a = createAssist({ runTurn: s.runTurn });
  const r = await a.ask({ screen: "mission", text: "go" });
  assert.deepEqual(r.patch, { objective: "Do it", roles: [{ name: "a", does: "b" }], systems: ["https://app.example.test"] });
});

test("non-JSON answer repaired once then returned as text", async () => {
  const s = scripted(["just words", "still words"]);
  const a = createAssist({ runTurn: s.runTurn });
  const r = await a.ask({ screen: "team", text: "size?" });
  assert.equal(s.prompts.length, 2);
  assert.equal(r.say, "just words");
  assert.equal(r.patch, null);
  const s2 = scripted(["words", '{"say":"fixed","patch":{"size":3}}']);
  const r2 = await createAssist({ runTurn: s2.runTurn }).ask({ screen: "team", text: "size?" });
  assert.deepEqual(r2, { msg_id: r2.msg_id, say: "fixed", patch: { size: 3 } });
});

test("history order, session per mission", async () => {
  const s = scripted(['{"say":"1","patch":null}', '{"say":"2","patch":null}']);
  const a = createAssist({ runTurn: s.runTurn, now });
  await a.ask({ screen: "operate", text: "q1", mission_id: "m1" });
  await a.ask({ screen: "operate", text: "q2", mission_id: "m1" });
  const h = await a.history("operate", "m1");
  assert.deepEqual(h.map((m) => m.text), ["q1", "1", "q2", "2"]);
  assert.deepEqual(h.map((m) => m.role), ["owner", "agent", "owner", "agent"]);
  assert.equal(s.opts[0]!.session_id, "assist-operate-m1");
  assert.deepEqual(await a.history("operate", "m2"), []);
});

test("operate prompt contains the snapshot and patch is null", async () => {
  const s = scripted(['{"say":"two steps","patch":{"objective":"x"}}']);
  const a = createAssist({ runTurn: s.runTurn, context: async (id) => ({ mission: id, steps: [{ n: 1, state: "done" }], machines_online: ["n1"] }) });
  const r = await a.ask({ screen: "operate", text: "status?", mission_id: "m1" });
  assert.match(s.prompts[0]!, /"steps":\[\{"n":1,"state":"done"\}\]/);
  assert.equal(r.patch, null);
});

test("no model -> E_UNAVAILABLE", async () => {
  await assert.rejects(createAssist({}).ask({ screen: "mission", text: "hi" }), (e: { code: string; message: string }) => e.code === "E_UNAVAILABLE" && e.message === NO_MODEL);
});

test("history persists in assist.json", async () => {
  const dir = fs.mkdtempSync("/tmp/assist-");
  const s = scripted(['{"say":"hi","patch":null}']);
  await createAssist({ runTurn: s.runTurn, stateDir: dir }).ask({ screen: "team", text: "yo" });
  assert.equal((await createAssist({ stateDir: dir }).history("team")).length, 2);
  assert.ok(fs.existsSync(`${dir}/assist.json`));
});

test("source never mentions secrets", () => {
  const src = fs.readFileSync(new URL("./assist.ts", import.meta.url), "utf8").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(src, /\bkey\b|token|secret/i);
});
