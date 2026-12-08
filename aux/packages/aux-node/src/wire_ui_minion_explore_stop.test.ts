// v1.0.12 (card t_f0c00ad9): a bare "stop" typed in a minion's own Agent Chat (its page chat, also the add-on's side panel) while that chat
// explores ends the exploring session: isExploring is false after, the agent turn is cancelled, ONE line is posted. Without exploring,
// "stop" is an ordinary turn as before.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isExploring } from "../../mission/src/learn/explore_stop.ts";
import type { ExplorePaneRow, ExploreSessionPort } from "../../mission/src/assist/explore_chat.ts";
import { createMinionChat } from "./wire_ui_minion.ts";

const PANE: ExplorePaneRow = { pane_id: "p-gev", app: "http://127.0.0.1:42003", title: "God's Eye View", owner_opened: true, in_canvas: true };
const ASK = "explore God's Eye View for 15 minutes";

async function until(f: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!f()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

function rig() {
  const log: string[] = [];
  let active = false;
  const port: ExploreSessionPort = {
    panes: () => [PANE],
    async start(p) {
      log.push("start");
      active = true;
      return { session_id: "lr-1", pane_id: p.pane_id, app: "God's Eye View", ends_at: new Date(Date.now() + 15 * 60_000).toISOString(), minutes: 15 };
    },
    status: () => ({ active, steps: 1 }),
    async finish(_id, o) {
      log.push(`finish save=${o?.save !== false}`);
      active = false;
      return { saved: [], steps: 1, refused: 0 };
    },
  };
  const chat = createMinionChat({
    turns: async () =>
      ({
        // an exploring turn runs until it is cancelled; any other turn answers at once
        turn: (_a: string, text: string, o: { session_id: string }) => {
          log.push(`turn ${o.session_id}`);
          return /safe exploring session/.test(text) ? new Promise(() => undefined) : Promise.resolve({ stop_reason: "end", text: "Nothing is running." });
        },
        cancel: async (a: string, s: string) => void log.push(`cancel ${a} ${s}`),
      }) as never,
    agent: async () => "missioner",
    explore: { session: () => port, setTimer: () => () => undefined },
  });
  return { chat, log };
}

test("minion chat: 'stop' while exploring ends it, cancels the agent turn and posts one line", async () => {
  const { chat, log } = rig();
  const running = chat.ask(ASK);
  const sid = chat.session();
  // R181 review fix: the exploring's agent turn runs in its own agent session (`<chat>~explore`); the chat id still names the exploring
  await until(() => isExploring(sid) && log.includes(`turn ${sid}~explore`));

  const said = await chat.ask("stop");
  assert.match(said, /^Stopped exploring God's Eye View as you asked/);
  assert.equal(isExploring(sid), false, "the exploring session ended");
  assert.ok(log.includes(`cancel missioner ${sid}~explore`), `the agent turn was cancelled: ${log.join(" | ")}`);
  assert.ok(log.includes("finish save=false"));
  await running;
  const h = chat.history().map((m) => `${m.role}: ${m.text}`);
  assert.deepEqual(h, [`owner: ${ASK}`, "owner: stop", `agent: ${said}`], "one line after the stop, none from the explore request");
  assert.equal(log.filter((l) => l.startsWith("turn ")).length, 1, "the stop never reached the agent");
});

test("minion chat: 'stop' with nothing exploring is an ordinary turn, as before", async () => {
  const { chat, log } = rig();
  const said = await chat.ask("stop");
  assert.match(said, /Nothing is running\./);
  assert.deepEqual(log, [`turn ${chat.session()}`]);
});
