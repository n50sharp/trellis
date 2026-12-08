// R181 (Kheira v1.0.20) review fix (t_92c8d907 #2): on the minion, a question typed while the chat explores (15-30 min) is answered at
// once. The exploring's agent turns run in their own agent session (`<chat>~explore`, like a machine's turn on the overlord), and the
// chat's queue is kept per agent session (`<chat>` and `<chat>|explore`). An exploring request that has to wait behind another one
// says so in the chat at once; a stop drops it. The fake runtime refuses a second turn in a busy session, like loop.ts runTurn.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isExploring } from "../../mission/src/learn/explore_stop.ts";
import type { ExplorePaneRow, ExploreSessionPort } from "../../mission/src/assist/explore_chat.ts";
import { NOT_SENT_STOPPED, waitingLine } from "../../mission/src/assist/turn_queue.ts";
import { createMinionChat } from "./wire_ui_minion.ts";

const PANE: ExplorePaneRow = { pane_id: "p-gev", app: "http://127.0.0.1:42003", title: "God's Eye View", owner_opened: true, in_canvas: true };
const ASK = "explore God's Eye View for 15 minutes";
const ASK2 = "explore God's Eye View for 20 minutes";

async function until(f: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

function rig() {
  const log: string[] = [];
  const busy = new Set<string>();
  const cancels = new Map<string, () => void>();
  let active = false;
  let starts = 0;
  const port: ExploreSessionPort = {
    panes: () => [PANE],
    async start(p) {
      starts++;
      active = true;
      return { session_id: `lr-${starts}`, pane_id: p.pane_id, app: "God's Eye View", ends_at: new Date(Date.now() + 15 * 60_000).toISOString(), minutes: 15 };
    },
    status: () => ({ active, steps: 1 }),
    async finish() {
      active = false;
      return { saved: [], steps: 1, refused: 0 };
    },
  };
  const chat = createMinionChat({
    turns: async () =>
      ({
        turn: async (_a: string, text: string, o: { session_id: string }) => {
          if (busy.has(o.session_id)) throw Object.assign(new Error(`turn already running for session ${o.session_id}`), { code: "E_CONFLICT" });
          busy.add(o.session_id);
          log.push(`turn ${o.session_id}`);
          try {
            // an exploring turn runs until it is cancelled; any other turn answers at once
            if (/safe exploring session/.test(text)) {
              await new Promise<void>((r) => cancels.set(o.session_id, r));
              return { stop_reason: "cancelled", text: "" };
            }
            return { stop_reason: "end", text: "It is noon." };
          } finally {
            busy.delete(o.session_id);
          }
        },
        cancel: async (a: string, s: string) => {
          log.push(`cancel ${a} ${s}`);
          cancels.get(s)?.();
          cancels.delete(s);
        },
      }) as never,
    agent: async () => "missioner",
    explore: { session: () => port, setTimer: () => () => undefined },
  });
  return { chat, log, starts: () => starts };
}

/** Ends the exploring left running by a test (a bare stop) and lets its request finish. */
async function cleanup(chat: ReturnType<typeof rig>["chat"], running: Promise<string>): Promise<void> {
  if (isExploring(chat.session())) await chat.ask("stop");
  await Promise.race([running.catch(() => ""), new Promise((r) => setTimeout(r, 2000))]);
}

test("minion: a question typed while the chat explores is answered at once (the exploring has its own agent session)", async () => {
  const { chat, log } = rig();
  const sid = chat.session();
  const exploring = chat.ask(ASK);
  try {
    await until(() => isExploring(sid) && log.includes(`turn ${sid}~explore`));
    const t0 = Date.now();
    const said = await Promise.race([chat.ask("what time is it?"), new Promise<string>((r) => setTimeout(() => r("(still waiting)"), 1500))]);
    assert.match(said, /It is noon\./, "answered while the exploring runs");
    assert.ok(Date.now() - t0 < 1500);
    assert.ok(log.includes(`turn ${sid}`), `the question ran in the chat's own session: ${log.join(" | ")}`);
    assert.equal(isExploring(sid), true, "the exploring goes on");
    const h = chat.history().map((m) => `${m.role}: ${m.text}`);
    const q = h.indexOf("owner: what time is it?");
    assert.ok(q >= 0 && /It is noon\./.test(h[q + 1] ?? ""), `the answer sits under its question: ${h.join(" | ")}`);
  } finally {
    await cleanup(chat, exploring);
  }
});

test("minion: an exploring request that must wait behind another one says so in the chat at once; a stop drops it", async () => {
  const { chat, log, starts } = rig();
  const sid = chat.session();
  const first = chat.ask(ASK);
  try {
    await until(() => isExploring(sid) && log.includes(`turn ${sid}~explore`));
    const second = chat.ask(ASK2);
    await until(() => chat.history().some((m) => m.role === "agent" && m.text === waitingLine(ASK2, "the exploring that runs now")));
    assert.ok(!chat.history().some((m) => m.role === "owner" && m.text === ASK2), "its own line goes in when its turn starts");
    const stop = await chat.ask("stop");
    assert.match(stop, /^Stopped exploring God's Eye View as you asked/);
    assert.equal(await second, NOT_SENT_STOPPED, "the waiting exploring request was dropped by the stop");
    assert.equal(starts(), 1, "the second exploring never started");
  } finally {
    await cleanup(chat, first);
  }
});

test("minion: /stop drops what waits for the exploring too and cancels the exploring's agent turn", async () => {
  const { chat, log, starts } = rig();
  const sid = chat.session();
  const first = chat.ask(ASK);
  try {
    await until(() => isExploring(sid) && log.includes(`turn ${sid}~explore`));
    const second = chat.ask(ASK2);
    await new Promise((r) => setTimeout(r, 10));
    const r = await chat.command!("stop", "", "owner");
    assert.match(r.say, /1 waiting message was not sent\./, r.say);
    assert.equal(await second, NOT_SENT_STOPPED);
    assert.ok(log.includes(`cancel missioner ${sid}~explore`), `the exploring's agent turn was cancelled: ${log.join(" | ")}`);
    assert.equal(starts(), 1);
  } finally {
    await cleanup(chat, first);
  }
});
