// R181 (Kheira v1.0.20) review fixes (t_92c8d907 #2, #4) on the overlord's Agent Chat:
// - /stop drops the messages waiting for a machine's agent or the Mission agent too, not only the helper's (same as a typed stop);
// - a message that waits for a machine's long run (an exploring takes 15-30 min) says so in the chat at once, never only "Thinking...".
import assert from "node:assert/strict";
import test from "node:test";
import { createAssist } from "./assist.ts";
import { ChatDropped, createChatQueue, NOT_SENT_STOPPED, waitingLine } from "./turn_queue.ts";

function slowMachine() {
  const releases: Array<() => void> = [];
  const machineTurn = async (_node: string, text: string): Promise<string> => {
    await new Promise<void>((r) => releases.push(r));
    return `machine did: ${text}`;
  };
  return { machineTurn, releaseAll: () => releases.splice(0).forEach((r) => r()), started: () => releases.length };
}

async function until(f: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

function rig() {
  const m = slowMachine();
  const a = createAssist({
    runTurn: async () => JSON.stringify({ say: "helper answer", patch: null }),
    machines: () => [{ node: "effibit01", name: "effibit01", online: true }],
    machineTurn: m.machineTurn as never,
    agentName: () => "",
  });
  return { a, m };
}

test("review #2: a message waiting for a busy machine's agent says plainly in the chat what it waits for", async () => {
  const { a, m } = rig();
  const first = a.ask({ screen: "team", text: "first long job", to: "machine:effibit01" });
  await until(() => m.started() === 1);
  const second = a.ask({ screen: "team", text: "and then check the disk", to: "machine:effibit01" });
  await new Promise((r) => setTimeout(r, 30));
  const h = (await a.history("team")).map((x) => `${x.role}: ${x.text}`);
  assert.ok(
    h.includes(`agent: ${waitingLine("and then check the disk", "effibit01's agent finishes your earlier request")}`),
    `the wait is said in the chat: ${h.join(" | ")}`,
  );
  assert.ok(!h.includes("owner: and then check the disk"), "its own line goes in when its turn starts");
  // a helper question meanwhile is answered at once (different agent session)
  const helper = await a.ask({ screen: "team", text: "what time is it" });
  assert.equal(helper.say, "helper answer");
  m.releaseAll();
  await first;
  await until(() => m.started() === 1);
  m.releaseAll();
  assert.match((await second).say, /machine did: and then check the disk/);
});

test("review #4: /stop drops the messages waiting for a machine's agent too (same as a typed stop)", async () => {
  const { a, m } = rig();
  const first = a.ask({ screen: "team", text: "first long job", to: "machine:effibit01" });
  await until(() => m.started() === 1);
  const waiting = a.ask({ screen: "team", text: "and then check the disk", to: "machine:effibit01" });
  await new Promise((r) => setTimeout(r, 10));
  const r = await a.command({ screen: "team", command: "stop", text: "" });
  assert.match(r.say, /1 waiting message was not sent\./, r.say);
  assert.equal((await waiting).say, NOT_SENT_STOPPED);
  m.releaseAll();
  await first;
  assert.equal(m.started(), 0, "the dropped message never reached the machine");
});

test("review #4: dropChat drops what waits for every agent of one chat, never another chat's", async () => {
  const q = createChatQueue();
  const hold = (key: string) => {
    let open!: () => void;
    const p = q.run(key, () => new Promise<string>((r) => (open = () => r("ran"))));
    return { p, open: () => open() };
  };
  const runs = ["c", "c|machine:x", "c|mission", "other"].map(hold);
  const waits = ["c", "c|machine:x", "c|mission", "other"].map((k) => q.run(k, async () => "never"));
  waits.forEach((w) => w.catch(() => undefined));
  assert.equal(q.dropChat("c"), 3);
  for (const w of waits.slice(0, 3)) await assert.rejects(w, (e: unknown) => e instanceof ChatDropped);
  assert.equal(q.waiting("other"), 1, "another chat is not touched");
  runs.forEach((r) => r.open());
  assert.deepEqual(await Promise.all(runs.map((r) => r.p)), ["ran", "ran", "ran", "ran"]);
  assert.equal(await waits[3], "never");
});
