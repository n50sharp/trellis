// R104b (Kheira v0.1.0): the agents' own prompts and the server's messages say Kheira; inside names stay as they are.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { ASSIST_PERSONA, PLANNER_PERSONA, WORKER_PERSONA } from "./agent_profiles.ts";
import { SerialPublisher } from "../../pane/src/live/publish.ts";
import { SocketCoreApi } from "./panes.ts";
import { publishMinionPage, readConfiguredPageUrl } from "./tailnet.ts";
import { startFakeCore } from "./testutil.ts";
import { overlordRunTurn } from "./wire_turns.ts";

test("R104b: every agent persona introduces the product as Kheira", () => {
  for (const p of [ASSIST_PERSONA, PLANNER_PERSONA, WORKER_PERSONA]) {
    assert.match(p, /Kheira/);
    assert.doesNotMatch(p, /Trellis/);
  }
});

test("R104b: the not-ready messages say Kheira; inside names (live header, env var) stay", async () => {
  const runTurn = overlordRunTurn({ turn: async () => ({ text: "ok" }), listAgents: async () => ["overlord"] });
  const notReady = (await runTurn({ mission_id: "assist:s1", prompt: "hi", attempt: 1 })).text;
  assert.match(notReady, /Restart Kheira so it can start/);
  assert.doesNotMatch(notReady, /restart Trellis/i);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r104b-"));
  const core = await startFakeCore(dir);
  const api = new SocketCoreApi(core.endpoint);
  try {
    await new SerialPublisher(api).publish({ kind: "live.nav", body_type: "application/json", origin: "agent", pane_id: "p1", t_ms: 1 }, new Uint8Array([1, 2]));
    assert.equal(core.published.length, 1, "Trellis-Live-Req header was sent");

    assert.equal(readConfiguredPageUrl(undefined, { TRELLIS_MINION_PAGE_URL: "https://m.example.ts.net:4480/mission/" }), "https://m.example.ts.net:4480/mission/");
    const warns: string[] = [];
    await publishMinionPage({
      port: 4480,
      configDir: dir,
      env: {},
      exec: async () => ({ ok: true }),
      readStatus: async () => JSON.stringify({ Self: {} }),
      onWarn: (m) => void warns.push(m),
    });
    assert.ok(warns.some((w) => /Open Kheira/.test(w) && !/Open Trellis/.test(w)), JSON.stringify(warns));
  } finally {
    api.close();
    await core.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
