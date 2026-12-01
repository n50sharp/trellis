// R76 (card jevact): the fast path settings routes. Real http server, in-memory settings.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { agreementGate, handleFast, type FastAgreement, type FastSettingsView } from "./api.ts";

async function serve(o: { start?: Partial<FastSettingsView>; agreement?: FastAgreement | null; model?: string } = {}) {
  let s: FastSettingsView = { mode: "shadow", readings: "off", daily_cap_usd: 0.5, ...o.start };
  const audits: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const deps = {
    owner: (req: http.IncomingMessage) => (typeof req.headers["trellis-login"] === "string" ? (req.headers["trellis-login"] as string) : null),
    read: () => ({ ...s }),
    write: (n: FastSettingsView) => void (s = n),
    agreement: () => (o.agreement === undefined ? { cases: 80, agrees: 78, version: "jev-1.14" } : o.agreement),
    model: () => o.model ?? "jev-1.14",
    today: () => ({ decisions: 7, avgMs: 280, costUsd: 0.00014, fellBack: 2 }),
    audit: (kind: string, payload: Record<string, unknown>) => void audits.push({ kind, payload }),
  };
  const server = http.createServer((req, res) => void handleFast(deps, req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/fast/settings`;
  return { base, audits, state: () => s, close: () => server.close() };
}

const post = (base: string, body: unknown, login?: string) => fetch(base, { method: "POST", headers: { "content-type": "application/json", ...(login ? { "Trellis-Login": login } : {}) }, body: JSON.stringify(body) });

test("GET shows the settings, the watched agreement and today's numbers", async () => {
  const s = await serve();
  try {
    const j = (await (await fetch(s.base)).json()) as any;
    assert.deepEqual(j, { mode: "shadow", readings: "off", daily_cap_usd: 0.5, agreement: { cases: 80, agrees: 78, model: "jev-1.14" }, today: { decisions: 7, avg_ms: 280, cost_usd: 0.00014, fell_back: 2 } });
  } finally {
    s.close();
  }
});

test("POST without an owner login is 401 and changes nothing", async () => {
  const s = await serve();
  try {
    const r = await post(s.base, { mode: "off" });
    assert.equal(r.status, 401);
    assert.equal(s.state().mode, "shadow");
    assert.deepEqual(s.audits, []);
  } finally {
    s.close();
  }
});

test("POST changes mode, readings and cap, and writes one config_change row that holds hashes, not values", async () => {
  const s = await serve();
  try {
    const r = await post(s.base, { mode: "off", readings: "reduced", daily_cap_usd: 0.25 }, "alice");
    assert.equal(r.status, 200);
    assert.deepEqual(s.state(), { mode: "off", readings: "reduced", daily_cap_usd: 0.25 });
    assert.equal(s.audits.length, 1);
    const a = s.audits[0]!;
    assert.equal(a.kind, "config_change");
    assert.equal(a.payload["file"], "fast.json");
    assert.equal(a.payload["key"], "mode,readings,daily_cap_usd");
    assert.equal(a.payload["by"], "human:alice");
    assert.match(String(a.payload["old_hash"]), /^[0-9a-f]{64}$/);
    assert.notEqual(a.payload["old_hash"], a.payload["new_hash"]);
    assert.doesNotMatch(JSON.stringify(a.payload), /reduced|0\.25/);
    // the same values again: nothing changed, no row
    await post(s.base, { mode: "off" }, "alice");
    assert.equal(s.audits.length, 1);
  } finally {
    s.close();
  }
});

test("mode on is refused below 95% agreement or below 50 cases, in plain words; it stays shadow", async () => {
  for (const [agreement, words] of [
    [{ cases: 80, agrees: 70, version: "jev-1.14" }, /87%.*needs 95%/],
    [{ cases: 49, agrees: 49, version: "jev-1.14" }, /Only 49 of the 50/],
    [null, /not been watched yet/],
    [{ cases: 90, agrees: 90, version: "jev-1.13" }, /jev-1\.13.*jev-1\.14/],
  ] as const) {
    const s = await serve({ agreement: agreement as FastAgreement | null });
    try {
      const r = await post(s.base, { mode: "on" }, "alice");
      assert.equal(r.status, 200);
      const j = (await r.json()) as any;
      assert.equal(j.mode, "shadow");
      assert.match(j.refused.why, words);
      assert.equal(s.state().mode, "shadow");
    } finally {
      s.close();
    }
  }
});

test("mode on is accepted at exactly 95% over exactly 50 cases for the current model", async () => {
  assert.equal(agreementGate({ cases: 50, agrees: 47, version: "jev-1.14" }, "jev-1.14").ok, false); // 94%
  assert.equal(agreementGate({ cases: 50, agrees: 48, version: "jev-1.14" }, "jev-1.14").ok, true); // 96%
  assert.equal(agreementGate({ cases: 100, agrees: 95, version: "jev-1.14" }, "jev-1.14").ok, true); // exactly 95%
  const s = await serve({ agreement: { cases: 100, agrees: 95, version: "jev-1.14" } });
  try {
    const j = (await (await post(s.base, { mode: "on" }, "alice")).json()) as any;
    assert.equal(j.mode, "on");
    assert.equal(j.refused, undefined);
    assert.equal(s.state().mode, "on");
    assert.equal(s.audits.length, 1);
  } finally {
    s.close();
  }
});

test("bad values are 400 and nothing is written", async () => {
  const s = await serve();
  try {
    for (const body of [{ mode: "loud" }, { readings: "all" }, { daily_cap_usd: -1 }, { daily_cap_usd: "5" }, { daily_cap_usd: 1000 }]) {
      assert.equal((await post(s.base, body, "alice")).status, 400, JSON.stringify(body));
    }
    assert.deepEqual(s.audits, []);
  } finally {
    s.close();
  }
});
