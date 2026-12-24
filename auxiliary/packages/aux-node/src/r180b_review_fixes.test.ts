// R180 part B review regressions (card t_4275cac2), aux-node side: the overlord's explore chat is bound to its agent, and the chat
// session id that rides in pane.act's request reaches the controller as opts.sessionId (not as part of the action).
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { TabHolds } from "../../mission/src/browserext/holds.ts";
import type { ExplorePaneRow, ExploreSessionPort } from "../../mission/src/assist/explore_chat.ts";
import { startPaneSocket, type PaneRpcController } from "./panes.ts";
import { OVERLORD_EXPLORE_AGENT, overlordExploreChat } from "./wire_ui_overlord.ts";

test("the overlord's explore chat runs its turns as the overlord agent, bound to the exploring run (no agent in the call)", async () => {
  const holds = new TabHolds();
  const row: ExplorePaneRow = { pane_id: "p-1", app: "https://gev.example.com", title: "God's Eye View", owner_opened: true, in_canvas: true };
  const session: ExploreSessionPort = {
    panes: () => [row],
    async start(p) {
      return { session_id: "s1", pane_id: p.pane_id, app: "God's Eye View", ends_at: new Date(Date.now() + 60_000).toISOString(), minutes: p.minutes };
    },
    status: () => ({ active: true, steps: 0 }),
    async finish() {
      return { saved: [], steps: 0, refused: 0 };
    },
  };
  let during: { holder?: string; agentAllowed?: boolean } = {};
  let profile: string | undefined;
  const chat = overlordExploreChat({
    session,
    runTurn: async (req) => {
      profile = req.profile;
      during = { holder: holds.holderOf("p-1")?.kind, agentAllowed: holds.freeFor("p-1", holds.sessionOfAgent("overlord", undefined)) };
      return { text: "mapped", stop_reason: "end" };
    },
    extra: { holds, setTimer: () => () => undefined, maxRounds: 1 },
  });
  await chat({ text: "explore this app for 3 minutes", session_id: "chat-9" });
  assert.equal(OVERLORD_EXPLORE_AGENT, "overlord");
  assert.equal(profile, "overlord");
  assert.equal(during.holder, "explore", "the exploring run holds the tab it explores");
  assert.equal(during.agentAllowed, true, "the overlord may act in the pane its own run holds");
});

function paneCall(socketPath: string, method: string, params?: unknown): Promise<{ result?: unknown; error?: unknown }> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ path: socketPath });
    let buf = "";
    sock.setEncoding("utf8");
    sock.on("error", reject);
    sock.on("connect", () => sock.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })}\n`));
    sock.on("data", (c: string) => {
      buf += c;
      const nl = buf.indexOf("\n");
      if (nl === -1) return;
      sock.destroy();
      const msg = JSON.parse(buf.slice(0, nl)) as { result?: unknown; error?: unknown };
      resolve(msg.error ? { error: msg.error } : { result: msg.result });
    });
  });
}

test("pane.act over the real socket: request.session_id becomes opts.sessionId and is not part of the action", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r180b-panesock-"));
  const socketPath = path.join(dir, "pane.sock");
  const seen: Array<{ request: unknown; opts: Record<string, unknown> }> = [];
  const ctl = {
    async act(_p: string, _a: string, request: unknown, opts: Record<string, unknown>) {
      seen.push({ request, opts });
      return { ok: true, step: 1, kind: "click", summary: "clicked e1" };
    },
  } as unknown as PaneRpcController;
  const srv = await startPaneSocket(ctl, socketPath);
  try {
    await paneCall(socketPath, "pane.act", { agent_id: "coder", pane_id: "p1", request: { kind: "click", ref: "e1", session_id: "s1" } });
    assert.deepEqual(seen[0]!.request, { kind: "click", ref: "e1" });
    assert.equal(seen[0]!.opts["sessionId"], "s1");
    await paneCall(socketPath, "pane.act", { agent_id: "coder", pane_id: "p1", request: { kind: "click", ref: "e1" } });
    assert.deepEqual(seen[1]!.request, { kind: "click", ref: "e1" });
    assert.equal("sessionId" in seen[1]!.opts, false);
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
