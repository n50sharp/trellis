// R124: Agent Chat shows what the agent does, step by step. A fake agent turn opens a skill, calls two tools (one fails),
// waits for an approval and gets a steer: the lines come in order, live, fold at the end, and a typed password never shows.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { createStepFeed, describeToolStart, describeToolEnd, oneLine, type StepEvent } from "./steps.ts";
import { handleAssist } from "./api.ts";
import type { Assist, AssistMessage } from "./assist.ts";

let tick = 0;
const clock = () => new Date(Date.UTC(2026, 11, 5, 10, 0, tick++));

function fakeTurn(feed: ReturnType<typeof createStepFeed>, key: string, mid: () => void): void {
  const ev = feed.observer(key);
  const call = (id: string, tool: string, args: unknown, ok: boolean, summary = ""): void => {
    ev({ type: "tool_execution_start", data: { tool_call_id: id, tool, args } } satisfies StepEvent);
    ev({ type: "tool_execution_end", data: { tool_call_id: id, ok, summary, duration_ms: 5 } } satisfies StepEvent);
  };
  call("c1", "skill_view", { name: "Turn on live flight" }, true);
  call("c2", "pane_act", { pane_id: "p1", kind: "click", text: "Live Flights" }, true);
  mid();
  call("c3", "pane_act", { pane_id: "p1", kind: "type", text: "hunter2-Secret!", ref: "e7" }, false, "E_NOT_FOUND: no field e7 on the page");
}

test("R124: skill, two tools (one fails), approval and steer show as plain lines in order, fold at the end", () => {
  const feed = createStepFeed({ now: clock });
  feed.begin("chat1");
  fakeTurn(feed, "chat1", () => {
    feed.notice({ request_id: "r1", state: "pending", pane_id: "p1", step: 1, kind: "click", label: "Book the flight", summary: "", wait_ms: 1000, deadline: 0 });
    feed.steer("chat1", "use the cheaper one");
  });
  assert.deepEqual(
    feed.live("chat1").map((s) => s.text),
    [
      "opened skill: Turn on live flight",
      "done",
      "clicked Live Flights",
      "done",
      "waiting for your approval: Book the flight",
      "got your guidance: use the cheaper one",
      "typed into item e7",
      "failed: no field e7 on the page",
    ],
  );
  assert.equal(feed.live("chat1")[0]!.kind, "skill");
  assert.equal(feed.live("chat1")[7]!.ok, false);
  // the typed password is nowhere in any line
  assert.ok(!JSON.stringify(feed.live("chat1")).includes("hunter2"));
  assert.equal(feed.running("chat1"), true);

  const reply: AssistMessage = { msg_id: "a1", role: "agent", text: "Done.", at: new Date(Date.UTC(2026, 11, 5, 11)).toISOString() };
  const early: AssistMessage = { msg_id: "o1", role: "owner", text: "turn on live flights", at: new Date(Date.UTC(2026, 11, 5, 9, 59)).toISOString() };
  const steps = feed.end("chat1");
  assert.equal(steps.length, 8);
  assert.equal(feed.running("chat1"), false);
  assert.deepEqual(feed.live("chat1"), []);
  const shown = feed.attach("chat1", [early, reply]);
  assert.equal(shown[1]!.steps?.length, 8);
  assert.equal(shown[0]!.steps, undefined);
  assert.equal(reply.steps, undefined, "the input list is not changed");
});

test("R124: an approval notice reaches a running turn once per state; none when no turn runs", () => {
  const feed = createStepFeed({ now: clock });
  const n = { request_id: "r9", pane_id: "p", step: 1, kind: "click", label: "Delete it", summary: "", wait_ms: 1, deadline: 0 } as const;
  feed.notice({ ...n, state: "pending" });
  feed.begin("c");
  feed.notice({ ...n, state: "pending" });
  feed.notice({ ...n, state: "pending" });
  feed.notice({ ...n, state: "denied" });
  assert.deepEqual(feed.live("c").map((s) => s.text), ["waiting for your approval: Delete it", "you denied: Delete it"]);
});

test("R124: plain lines for the tools, long arguments are one cut line, secrets are hidden", () => {
  assert.equal(describeToolStart("pane_open", { url: "https://www.example.com/a?token=abc#x" }).text, "opened example.com/a");
  assert.equal(describeToolStart("pane_snapshot", {}).text, "read the page");
  assert.equal(describeToolStart("run_skill", { name: "show cloud layer" }).text, "ran skill: show cloud layer");
  assert.equal(describeToolStart("mission_finding", {}).text, "used mission finding");
  assert.equal(describeToolStart("pane_act", { kind: "type", text: "my password is hunter2" }).text, "typed into a field");
  const long = describeToolStart("skill_view", { name: "x ".repeat(200) }).text;
  assert.ok(long.length <= 90 && !long.includes("\n"));
  assert.equal(describeToolEnd(false, "E_BAD: password: hunter2 was refused").text, "failed: password: •••• was refused");
  assert.equal(describeToolEnd(true, "").text, "done");
  assert.ok(!oneLine("Bearer abcdefghijklmnop and sk-abcdefghijklmnopqrstu").includes("abcdefghij"));
});

test("R124: steps of a rolled session (sid~r2) belong to the same chat", async () => {
  const { stepChatKey } = await import("./index.ts");
  assert.equal(stepChatKey("assist-operate~r2"), "assist-operate");
  assert.equal(stepChatKey("assist-operate"), "assist-operate");
});

async function get(handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>): Promise<{ status: number; body: Record<string, unknown> }> {
  const server = http.createServer((req, res) => void handler(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const port = (server.address() as { port: number }).port;
    const r = await fetch(`http://127.0.0.1:${port}/mission/api/assist?screen=operate`);
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  } finally {
    server.close();
  }
}

test("R124: GET assist carries the live steps only while the agent works (the chat's existing poll)", async () => {
  const feed = createStepFeed({ now: clock });
  feed.begin("c");
  feed.observer("c")({ type: "tool_execution_start", data: { tool_call_id: "1", tool: "pane_snapshot", args: {} } });
  let working = true;
  const assist = {
    history: async () => [] as AssistMessage[],
    working: async () => working,
    steps: async () => feed.live("c"),
  } as unknown as Assist;
  const handler = (req: http.IncomingMessage, res: http.ServerResponse) => handleAssist(req, res, { assist, owner: () => "human:o" });
  const live = await get(handler);
  assert.equal(live.status, 200);
  assert.equal(live.body.working, true);
  assert.deepEqual((live.body.steps as Array<{ text: string }>).map((s) => s.text), ["read the page"]);
  working = false;
  const idle = await get(handler);
  assert.equal(idle.body.steps, undefined);
});

test("R125: a progress message becomes one step line; an ordinary message_end adds nothing", () => {
  const feed = createStepFeed({ now: clock });
  feed.begin("c");
  const ev = feed.observer("c");
  ev({ type: "message_end", data: { content: [{ type: "text", text: "just a reply" }] } });
  assert.deepEqual(feed.live("c"), []);
  ev({ type: "message_end", data: { progress: true, content: [{ type: "text", text: "50 steps used; still working on: x" }] } });
  assert.deepEqual(
    feed.live("c").map((s) => [s.kind, s.text]),
    [["action", "50 steps used; still working on: x"]],
  );
});
