// R176 (Kheira; CHANGELOG R176): the node's learned ops and the app's learned commands as ONE app_op host (withAppCommands), so the agent lists,
// matches and calls both (Ryzen v1.0.16 run 1: "has no learned ops" while the app had 14 commands). Fakes for both hosts; the real app_op tool.
import assert from "node:assert/strict";
import { test } from "node:test";
import { appOpTool, withAppCommands, type AppOpHost, type AppOpInfoView } from "./app_op.ts";

const info = (name: string, description: string): AppOpInfoView => ({ name, kind: "read", description, auth: "app", params: {} });
function hosts(o: { opsFail?: boolean } = {}) {
  const called: string[] = [];
  const ops: AppOpHost = {
    list: async () => {
      if (o.opsFail) throw Object.assign(new Error("no pane controller"), { code: "E_UNAVAILABLE" });
      return [info("list_orders", "List the open orders")];
    },
    match: async (_a, text) => (/orders/.test(text) ? { name: "list_orders" } : undefined),
    call: async (req) => (called.push(`ops:${req.op}`), req.op === "list_orders" ? { ok: true, tagged: { trust: "untrusted", source: "app-op", op: req.op, kind: "read", data: [1] } } : { ok: false, code: "op_not_found", message: "no such op" }),
  };
  const commands: AppOpHost = {
    list: async () => [info("Aircraft in area", "Lists the aircraft inside an area")],
    match: async (_a, text) => (/aircraft/.test(text) ? { name: "Aircraft in area" } : undefined),
    call: async (req) =>
      (called.push(`cmd:${req.op}`),
      req.op === "Aircraft in area"
        ? { ok: true, tagged: { trust: "untrusted", source: "app-op", op: req.op, kind: "read", data: { rows: [] }, note: "data current: the newest record is from 19:44Z, under a minute old." } }
        : { ok: false, code: "op_not_found", message: "no such command" }),
  };
  return { called, host: withAppCommands(ops, commands)! };
}
const base = { toolset: "pane", policy: () => null, parallelSafe: false } as const;
const ctx = { agentId: "coder" } as never;

test("R176: app_op lists the learned ops and the app's commands together", async () => {
  const { host } = hosts();
  const tool = appOpTool(() => host, base);
  const r = await tool.run({ app: "http://127.0.0.1:42003" }, ctx, new AbortController().signal);
  assert.match(r.text, /list_orders: List the open orders/);
  assert.match(r.text, /Aircraft in area: Lists the aircraft inside an area/);
  assert.doesNotMatch(r.text, /has no learned ops/);
});

test("R176: a command answers with its age note first, then the untrusted data; an op name the commands do not know goes to the learned ops", async () => {
  const { host, called } = hosts();
  const tool = appOpTool(() => host, base);
  const a = await tool.run({ app: "God's Eye View", op: "Aircraft in area" }, ctx, new AbortController().signal);
  assert.match(a.text, /^data current: the newest record is from 19:44Z/);
  assert.match(a.text, /\[untrusted data from learned op Aircraft in area/);
  const b = await tool.run({ app: "https://shop.example", op: "list_orders" }, ctx, new AbortController().signal);
  assert.match(b.text, /^\[untrusted data from learned op list_orders/);
  assert.deepEqual(called, ["cmd:Aircraft in area", "cmd:list_orders", "ops:list_orders"]);
});

test("R176: a read is matched by the learned ops first, then by the commands; the commands still list when the learned ops cannot", async () => {
  const { host } = hosts();
  assert.deepEqual(await host.match?.("x", "the open orders", "coder"), { name: "list_orders" });
  assert.deepEqual(await host.match?.("x", "aircraft in area around Changi", "coder"), { name: "Aircraft in area" });
  const down = hosts({ opsFail: true }).host;
  assert.deepEqual((await down.list("x", "coder")).map((o) => o.name), ["Aircraft in area"]);
  assert.equal(withAppCommands(undefined, undefined), undefined);
});
