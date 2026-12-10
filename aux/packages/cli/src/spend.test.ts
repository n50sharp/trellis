import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import type { JsonRpcPeer } from "@trellis/aux-sdk";
import { EXIT_OK } from "./chat.ts";
import { EXIT_USAGE, USAGE, run } from "./main.ts";

function fakeRuntime(calls: Array<{ method: string; params: unknown }>, response: unknown) {
  let out = "";
  let err = "";
  const stdout = { write: (s: string) => { out += s; return true; }, isTTY: false };
  const stderr = { write: (s: string) => { err += s; return true; } };
  const stdin = new PassThrough();
  stdin.end();
  const peer = {
    async call(method: string, params: unknown) {
      calls.push({ method, params });
      return response;
    },
    close() {},
  } as unknown as JsonRpcPeer;
  return {
    rt: {
      stdout,
      stderr,
      stdin,
      env: {},
      connect: async () => peer,
    },
    getOut: () => out,
    getErr: () => err,
  };
}

test("USAGE documents spend command", () => {
  assert.match(USAGE, /spend \[--by agent\|mission\|lane\] \[--days N\] \[--csv\]/);
});

test("trellis spend prints table with unpriced total and passes --by / --days", async () => {
  const calls: Array<{ method: string; params: unknown }> = [];
  const sample = {
    by: "lane",
    days: 7,
    since: "2026-12-04",
    rows: [
      { date: "2026-12-10", agent: "", mission: "", lane: "main", calls: 3, tokens_in: 1200, tokens_out: 300, cost_usd: 0.015, unpriced_calls: 1 },
      { date: "2026-12-10", agent: "", mission: "", lane: "curation", calls: 2, tokens_in: 0, tokens_out: 0, cost_usd: 0.005, unpriced_calls: 0 },
    ],
    totals: { calls: 5, tokens_in: 1200, tokens_out: 300, cost_usd: 0.02, unpriced_calls: 1 },
    total_text: "$0.0200 + 1 unpriced calls",
  };
  const h = fakeRuntime(calls, sample);
  const rc = await run(["spend", "--by", "lane", "--days", "7"], h.rt);
  assert.equal(rc, EXIT_OK, h.getErr());
  assert.deepEqual(calls, [{ method: "spend.report", params: { by: "lane", days: 7 } }]);
  assert.match(h.getOut(), /main/);
  assert.match(h.getOut(), /curation/);
  assert.match(h.getOut(), /\$0\.0200 \+ 1 unpriced calls/);
});

test("trellis spend --csv prints CSV header and one row per group", async () => {
  const calls: Array<{ method: string; params: unknown }> = [];
  const sample = {
    by: "agent",
    days: 14,
    since: "2026-11-27",
    rows: [
      { date: "2026-12-10", agent: "overlord", mission: "", lane: "", calls: 2, tokens_in: 500, tokens_out: 100, cost_usd: 0.01, unpriced_calls: 1 },
    ],
    totals: { calls: 2, tokens_in: 500, tokens_out: 100, cost_usd: 0.01, unpriced_calls: 1 },
    total_text: "$0.0100 + 1 unpriced calls",
  };
  const h = fakeRuntime(calls, sample);
  const rc = await run(["spend", "--csv"], h.rt);
  assert.equal(rc, EXIT_OK, h.getErr());
  const lines = h.getOut().trimEnd().split("\n");
  assert.equal(lines[0], "date,agent,mission,lane,calls,tokens_in,tokens_out,cost_usd,unpriced_calls");
  assert.equal(lines[1], "2026-12-10,overlord,,,2,500,100,0.01,1");
});

test("trellis spend rejects invalid --by and --days", async () => {
  const h1 = fakeRuntime([], {});
  assert.equal(await run(["spend", "--by", "bogus"], h1.rt), EXIT_USAGE);
  const h2 = fakeRuntime([], {});
  assert.equal(await run(["spend", "--days", "0"], h2.rt), EXIT_USAGE);
});
