// R176 (Kheira; CHANGELOG R176): Changi run on Ryzen v1.0.16 (docs/e2e-ryzen/2026-12-08/M1-chat-v116-run1.txt): through the production wiring the
// agent's app_op answered "http://127.0.0.1:42003 has no learned ops. Use pane_snapshot and pane_act." and "God's Eye View has no learned ops", and
// pane_act kind read "E_NOT_FOUND no learned op of http://127.0.0.1:42003 fits ...": the node answered only from the app-driver read_ops of its
// skills folder, never from the app's learned commands (skills whose way is the app's own tool), which the runner runs. Here the node's command
// host (set by the learn wiring, as on a real node) joins the pane socket's app_op answers. Real PaneController, real pane socket, real agent
// tools over the core shape; the command host is the real one over a fake app (its tools) at the edge.
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PaneController } from "../../pane/src/controller/pane.ts";
import { fakeCore } from "../../pane/src/controller/fake.ts";
import { paneTools } from "../../tools/src/pane.ts";
import { CorePaneHost, type PaneCore } from "../../agent-runtime/src/pane-host.ts";
import { commandOps, type CommandSkillView } from "../../mission/src/plan/command_ops.ts";
import type { ToolStep } from "../../mission/src/learn/tool_way.ts";
import { setNodeCommandOps, startPaneSocket } from "./panes.ts";

// the Ryzen app is on 127.0.0.1:42003; any address shows the same here
const ORIGIN = "http://gev.test:42003";
const APP = { name: "God's Eye View", origin: ORIGIN };

function paneCall(socketPath: string, method: string, params?: unknown): Promise<{ result?: unknown; error?: { code: number; message: string; data?: { code: string; message: string } } }> {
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
      const msg = JSON.parse(buf.slice(0, nl)) as { result?: unknown; error?: { code: number; message: string; data?: { code: string; message: string } } };
      resolve(msg.error ? { error: msg.error } : { result: msg.result });
    });
  });
}
const socketPaneCore = (socketPath: string): PaneCore => ({
  async call<R>(method: string, params: Record<string, unknown>): Promise<R> {
    const r = await paneCall(socketPath, method, params);
    if (r.error) throw Object.assign(new Error(r.error.data?.message ?? r.error.message), { code: r.error.data?.code ?? "E_INTERNAL" });
    return r.result as R;
  },
});

async function chain() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-r176-"));
  const core = fakeCore({ decision: "approve" });
  // the node has NO app-driver read_ops for the app (as on Ryzen): only its learned commands
  const ctl = new PaneController({ api: core.api, learnedOps: { ops: () => [] } });
  const calls: Array<{ tool: string; args: Record<string, unknown>; from?: string }> = [];
  const skills: CommandSkillView[] = [
    { name: "Aircraft in area", goal: "Lists the aircraft inside an area", app: APP, way: { via: "mcp", endpoint: "/mcp", steps: [{ tool: "aircraft_in_area", args: { area: { lat: 37.5, lon: -95, radius_km: 1000 } }, kind: "read" }] } },
    { name: "Show in gods eye view", goal: "Flies the map to a place", app: APP, way: { via: "mcp", endpoint: "/mcp", steps: [{ tool: "show_in_gods_eye_view", args: { area: { lat: 37.5, lon: -95, radius_km: 1000 } }, kind: "read" }] } },
  ];
  const panes = new Map<string, string>();
  setNodeCommandOps(
    commandOps({
      commands: async () => skills,
      client: (origin, agentId, paneId) => {
        const from = paneId ?? [...panes.entries()].find(([, o]) => o === origin)?.[0];
        if (!from) return undefined;
        return { origin, call: async (_w: unknown, step: ToolStep) => (calls.push({ tool: step.tool, args: step.args, from }), { ok: true, data: { rows: [{ callsign: "SIA5", icao24: "76cd71", lat: 1.4, lon: 104, time: new Date().toISOString() }] } }) };
      },
    }),
  );
  const socketPath = path.join(dir, "pane.sock");
  const srv = await startPaneSocket(ctl, socketPath);
  const host = new CorePaneHost(socketPaneCore(socketPath));
  const tools = paneTools(() => host);
  core.browser.setPageFetch(() => ({ status: 200, text: "{}" }));
  const opened = await ctl.open({ agentId: "coder", url: `${ORIGIN}/` });
  panes.set(opened.pane.pane_id, ORIGIN);
  const ctx = { agentId: "coder", sessionId: "s1" } as never;
  const tool = (n: string) => tools.find((t) => t.name === n)!;
  return {
    calls, tool, ctx, paneId: opened.pane.pane_id,
    async done() {
      setNodeCommandOps(null);
      await ctl.closeAll("stop");
      await srv.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("R176: app_op without op lists the app's learned commands by its address or its name (run 1 got 'has no learned ops')", async () => {
  const c = await chain();
  try {
    for (const app of [ORIGIN, `${ORIGIN}/`, "God's Eye View"]) {
      const listed = await c.tool("app_op").run({ app }, c.ctx, new AbortController().signal);
      assert.doesNotMatch(listed.text, /has no learned ops/, app);
      assert.match(listed.text, /Aircraft in area: Lists the aircraft inside an area/, app);
      assert.match(listed.text, /Show in gods eye view/, app);
    }
  } finally {
    await c.done();
  }
});

test("R176: app_op runs the app's read command in one call from the agent's pane, and pane_act kind read finds it from plain words", async () => {
  const c = await chain();
  try {
    const out = await c.tool("app_op").run({ app: ORIGIN, op: "Aircraft in area", args: { area: { lat: 1.3644, lon: 103.9915, radius_km: 30 } } }, c.ctx, new AbortController().signal);
    assert.equal(out.isError, undefined, out.text);
    assert.match(out.text, /untrusted data from learned op Aircraft in area/);
    assert.match(out.text, /SIA5/);
    assert.match(out.text, /current/, "the answer says how old its data is");
    assert.deepEqual(c.calls[0], { tool: "aircraft_in_area", args: { area: { lat: 1.3644, lon: 103.9915, radius_km: 30 } }, from: c.paneId });
    const read = await c.tool("pane_act").run({ pane_id: c.paneId, kind: "read", text: "aircraft in area around Singapore Changi Airport" }, c.ctx, new AbortController().signal);
    assert.equal(read.isError, undefined, read.text);
    assert.match(read.text, /read via API Aircraft in area/);
    assert.match(read.text, /SIA5/);
    const shown = await c.tool("app_op").run({ app: "God's Eye View", op: "Show in gods eye view", args: { "area.lat": 1.4, "area.lon": 104 } }, c.ctx, new AbortController().signal);
    assert.equal(shown.isError, undefined, shown.text);
    assert.equal(c.calls.at(-1)?.tool, "show_in_gods_eye_view");
  } finally {
    await c.done();
  }
});
