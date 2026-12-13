// Unit tests for ./http.ts (dynamic import so pinning tests run before ./http.ts exists)
// and pinning tests for existing mission HTTP route handlers.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import { createBrowserExtHttp } from "./browserext/http.ts";
import { BrowserExtError, type BrowserExtService } from "./browserext/service.ts";
import { handleCanvasState } from "./canvasstate/api.ts";
import type { CanvasState } from "./canvasstate/state.ts";
import { handleFast, type FastApiDeps } from "./fast/api.ts";
import { handlePlannerHttp } from "./learn/plan_journal_http.ts";
import type { PlanJournalStore } from "./learn/plan_journal.ts";
import { handleSkillHealthHttp } from "./learn/health_http.ts";
import { handleMemoryHttp, type MemoryReadView } from "./memory/memory_http.ts";
import { createMissionHandler } from "./web/routes.ts";
import { MissionWebError, type MissionRecord, type MissionWebService } from "./web/types.ts";
import { createMinionUi } from "./minionui/ui.ts";
import { handleOpenApp } from "./openapp/api.ts";
import { OpenAppError, type OpenAppService } from "./openapp/service.ts";
import { handleRecommendation } from "./trust/recommend.ts";
import { createMinionAgentsHttp } from "./chat/minion_agents.ts";
import { handleTeam } from "./team/api.ts";
import type { Team } from "./team/team.ts";
import { handleTerminal } from "./terminal/api.ts";
import type { TerminalService } from "./terminal/service.ts";
import { handleRules } from "./rules/api.ts";
import type { Drafts } from "./rules/drafts.ts";
import { GoalJudge, handleJudgeHttp } from "./judge/confirm.ts";
import type { JudgeMissionsPort } from "./judge/turn.ts";
import { handleMode } from "./trust/api.ts";
import type { Modes } from "./trust/modes.ts";
import { handleAssist } from "./assist/api.ts";
import type { Assist } from "./assist/assist.ts";
import { handleChatHttp, MissionChat, type ChatApprovalsPort, type ChatFleetPort, type ChatTasksPort } from "./chat/api.ts";
import type { Alerts } from "./chat/alerts.ts";
import { handleWelcome } from "./welcome/api.ts";
import type { Welcome } from "./welcome/welcome.ts";
import type { FlowState } from "./welcome/flow.ts";
import { handleTraces } from "./traces/api.ts";
import { handleBackup } from "./backup/api.ts";
import { handleUpdates } from "./updates/api.ts";
import type { UpdateRollout } from "./updates/rollout.ts";
import { createVoiceServer } from "./voice/server.ts";
import { createKanbanHandler } from "./kanban/api.ts";
import type { KanbanBoard, KanbanProjection } from "./kanban/project.ts";

// ---- helpers ----

function fakeReq(body: string | Buffer = ""): http.IncomingMessage {
  const s = new PassThrough();
  s.end(typeof body === "string" ? Buffer.from(body, "utf8") : body);
  return s as unknown as http.IncomingMessage;
}

function fakeRes() {
  let status = 0;
  let headers: Record<string, string> = {};
  let raw = "";
  const res = {
    writeHead(code: number, hdrs: Record<string, string> = {}) {
      status = code;
      headers = {};
      for (const [k, v] of Object.entries(hdrs)) headers[k.toLowerCase()] = v;
      return res;
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) raw += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : chunk;
      return res;
    },
  } as unknown as http.ServerResponse;
  return {
    res,
    get status() { return status; },
    get headers() { return headers; },
    get text() { return raw; },
    json() { return JSON.parse(raw) as Record<string, unknown>; },
  };
}

async function withServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => unknown | Promise<unknown>,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: { code: "E_INTERNAL", message: String(err) } }));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("unexpected server address");
  try {
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function sendReq(
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
): Promise<{ status: number; headers: Headers; body: Record<string, unknown> }> {
  const r = await fetch(url, init);
  const body = (await r.json()) as Record<string, unknown>;
  return { status: r.status, headers: r.headers, body };
}

type ErrorBody = { error: { code: string; message: string; retryable?: boolean; pane_id?: string } };

// ---- 1. Unit tests for ./http.ts ----

test("http: readJsonObject empty body and valid object", async () => {
  const mod = await import("./http.ts");
  assert.deepEqual(await mod.readJsonObject(fakeReq("")), {});
  assert.deepEqual(await mod.readJsonObject(fakeReq("   \n")), {});
  await assert.rejects(
    () => mod.readJsonObject(fakeReq(""), { allowEmpty: false }),
    (err: unknown) => (err as { code?: string; status?: number }).code === "E_BAD_REQUEST" && (err as { status?: number }).status === 400,
  );
  assert.deepEqual(await mod.readJsonObject(fakeReq('{"ok":true,"n":2}')), { ok: true, n: 2 });
});

test("http: readJsonObject bad JSON modes (throw, empty, null)", async () => {
  const mod = await import("./http.ts");
  await assert.rejects(
    () => mod.readJsonObject(fakeReq("{bad")),
    (err: unknown) => (err as { code?: string; status?: number }).code === "E_BAD_REQUEST" && (err as { status?: number }).status === 400,
  );
  await assert.rejects(
    () => mod.readJsonObject(fakeReq("{bad"), { badJson: "throw" }),
    (err: unknown) => (err as { code?: string; status?: number }).code === "E_BAD_REQUEST" && (err as { status?: number }).status === 400,
  );
  assert.deepEqual(await mod.readJsonObject(fakeReq("{bad"), { badJson: "empty" }), {});
  assert.equal(await mod.readJsonObject(fakeReq("{bad"), { badJson: "null" }), null);
});

test("http: readJsonObject non-object JSON handling", async () => {
  const mod = await import("./http.ts");
  for (const raw of ["null", "[]", '"str"', "123"]) {
    await assert.rejects(
      () => mod.readJsonObject(fakeReq(raw), { badJson: "throw" }),
      (err: unknown) => (err as { code?: string; status?: number }).code === "E_BAD_REQUEST" && (err as { status?: number }).status === 400,
    );
    assert.deepEqual(await mod.readJsonObject(fakeReq(raw), { badJson: "empty" }), {});
    assert.equal(await mod.readJsonObject(fakeReq(raw), { badJson: "null" }), null);
  }
});

test("http: readJsonObject maxBytes enforcement and boundary", async () => {
  const mod = await import("./http.ts");
  const over = Buffer.alloc(101, 97);
  await assert.rejects(
    () => mod.readJsonObject(fakeReq(over), { maxBytes: 100 }),
    (err: unknown) => (err as { code?: string; status?: number }).code === "E_BAD_REQUEST" && (err as { status?: number }).status === 400,
  );
  await assert.rejects(
    () => mod.readJsonObject(fakeReq(over), { maxBytes: 100, tooLargeStatus: 413 }),
    (err: unknown) => (err as { code?: string; status?: number }).code === "E_BAD_REQUEST" && (err as { status?: number }).status === 413,
  );
  assert.equal(await mod.readJsonObject(fakeReq(over), { maxBytes: 100, badJson: "null" }), null);

  const exact = JSON.stringify({ k: "a".repeat(20) });
  assert.deepEqual(await mod.readJsonObject(fakeReq(exact), { maxBytes: Buffer.byteLength(exact) }), { k: "a".repeat(20) });
  assert.deepEqual(await mod.readJsonObject(fakeReq(exact), { maxBytes: Buffer.byteLength(exact) + 1 }), { k: "a".repeat(20) });
});

test("http: sendJson writes status, headers, JSON body, and merges optional headers", async () => {
  const mod = await import("./http.ts");
  const r1 = fakeRes();
  mod.sendJson(r1.res, 201, { created: true });
  assert.equal(r1.status, 201);
  assert.equal(r1.headers["content-type"], "application/json; charset=utf-8");
  assert.equal(r1.headers["cache-control"], "no-store");
  assert.deepEqual(r1.json(), { created: true });

  const r2 = fakeRes();
  mod.sendJson(r2.res, 200, { ok: true }, mod.NOSNIFF_HEADERS);
  assert.equal(r2.headers["x-content-type-options"], "nosniff");

  const r3 = fakeRes();
  mod.sendJson(r3.res, 405, { ok: false }, { Allow: "GET" });
  assert.equal(r3.status, 405);
  assert.equal(r3.headers["allow"], "GET");
});

test("http: ERROR_STATUS, fail, and sendError mapping, overrides, retryable, pane_id", async () => {
  const mod = await import("./http.ts");
  const expected: Record<string, number> = {
    E_BAD_REQUEST: 400,
    E_UNAUTHENTICATED: 401,
    E_FORBIDDEN: 403,
    E_POLICY_FORBID: 403,
    E_NEEDS_APPRENTICE: 403,
    E_DENIED: 403,
    E_NOT_FOUND: 404,
    E_CONFLICT: 409,
    E_UNAVAILABLE: 503,
    E_TIMEOUT: 504,
  };
  assert.deepEqual(mod.ERROR_STATUS, expected);

  for (const [code, status] of Object.entries(expected)) {
    const r = fakeRes();
    mod.sendError(r.res, mod.fail(code, `msg-${code}`));
    assert.equal(r.status, status);
    const body = r.json() as ErrorBody;
    assert.equal(body.error.code, code);
    assert.equal(body.error.message, `msg-${code}`);
  }

  // Unknown code -> 500; plain Error -> 500 E_INTERNAL
  const rUnknown = fakeRes();
  mod.sendError(rUnknown.res, mod.fail("E_SOMETHING_ELSE", "mystery"));
  assert.equal(rUnknown.status, 500);
  assert.equal((rUnknown.json() as ErrorBody).error.code, "E_SOMETHING_ELSE");

  const rPlain = fakeRes();
  mod.sendError(rPlain.res, new Error("boom"));
  assert.equal(rPlain.status, 500);
  assert.equal((rPlain.json() as ErrorBody).error.code, "E_INTERNAL");
  assert.equal((rPlain.json() as ErrorBody).error.message, "boom");

  // err.status overrides ERROR_STATUS (413, 426, 502)
  for (const st of [413, 426, 502]) {
    const r = fakeRes();
    mod.sendError(r.res, mod.fail("E_BAD_REQUEST", "override", st));
    assert.equal(r.status, st);
  }

  // opts.statusMap overrides ERROR_STATUS
  const rMap = fakeRes();
  mod.sendError(rMap.res, mod.fail("E_UNAVAILABLE", "rate"), { statusMap: { E_UNAVAILABLE: 429 } });
  assert.equal(rMap.status, 429);

  // opts.retryable: "auto", true, false
  const rAuto500 = fakeRes();
  mod.sendError(rAuto500.res, mod.fail("E_TIMEOUT", "slow"), { retryable: "auto" });
  assert.equal((rAuto500.json() as ErrorBody).error.retryable, true);

  const rAuto400 = fakeRes();
  mod.sendError(rAuto400.res, mod.fail("E_BAD_REQUEST", "bad"), { retryable: "auto" });
  assert.equal((rAuto400.json() as ErrorBody).error.retryable, false);

  const rAutoErrFalse = fakeRes();
  mod.sendError(rAutoErrFalse.res, Object.assign(mod.fail("E_TIMEOUT", "no-retry"), { retryable: false }), { retryable: "auto" });
  assert.equal((rAutoErrFalse.json() as ErrorBody).error.retryable, false);

  const rAutoErrTrue = fakeRes();
  mod.sendError(rAutoErrTrue.res, Object.assign(mod.fail("E_BAD_REQUEST", "retry-anyway"), { retryable: true }), { retryable: "auto" });
  assert.equal((rAutoErrTrue.json() as ErrorBody).error.retryable, true);

  const rTrue = fakeRes();
  mod.sendError(rTrue.res, mod.fail("E_BAD_REQUEST", "bad"), { retryable: true });
  assert.equal((rTrue.json() as ErrorBody).error.retryable, true);

  const rFalse = fakeRes();
  mod.sendError(rFalse.res, mod.fail("E_TIMEOUT", "slow"), { retryable: false });
  assert.equal((rFalse.json() as ErrorBody).error.retryable, false);

  // err.pane_id forwarded when present
  const rPane = fakeRes();
  mod.sendError(rPane.res, Object.assign(mod.fail("E_UNREACHABLE", "down", 502), { pane_id: "p-9" }));
  assert.equal(rPane.status, 502);
  assert.equal((rPane.json() as ErrorBody).error.pane_id, "p-9");
});

// ---- 2. Pinning tests against existing route handlers ----

test("pin: browserext/http.ts", async () => {
  const svc = {
    nodeId: "n1",
    issueTicket() { throw new BrowserExtError("E_UNAVAILABLE", "busy"); },
    pair: () => ({ session_token: "t", node_id: "n1", expires_at: "2030-01-01T00:00:00Z" }),
    status: () => ({ connected: false }),
    list: () => [],
    learnHandler: () => null,
    isExtId: () => false,
    has: () => false,
    canConnect: () => false,
    connect: () => {},
  } as unknown as BrowserExtService;
  const h = createBrowserExtHttp(svc);

  await withServer((req, res) => h.handle(req, res), async (base) => {
    const big = await sendReq(`${base}/mission/api/browser/pair`, { method: "POST", body: "x".repeat(8 * 1024 + 1) });
    assert.equal(big.status, 400);
    assert.equal((big.body as ErrorBody).error.code, "E_BAD_REQUEST");
    assert.equal(big.headers.get("x-content-type-options"), "nosniff");

    const bad = await sendReq(`${base}/mission/api/browser/pair`, { method: "POST", body: "{bad" });
    assert.equal(bad.status, 400);
    assert.equal((bad.body as ErrorBody).error.code, "E_BAD_REQUEST");
    assert.equal(bad.headers.get("x-content-type-options"), "nosniff");

    const unavail = await sendReq(`${base}/mission/api/browser/ticket`, { method: "POST" });
    assert.equal(unavail.status, 429);
    assert.equal((unavail.body as ErrorBody).error.code, "E_UNAVAILABLE");
    assert.equal(unavail.headers.get("x-content-type-options"), "nosniff");
  });
});

test("pin: canvasstate/api.ts", async () => {
  const deps = { owner: () => "ana", state: {} as unknown as CanvasState };
  await withServer((req, res) => handleCanvasState(deps, req, res), async (base) => {
    const big = await sendReq(`${base}/mission/api/missions/m1/canvas-state`, { method: "POST", body: "x".repeat(64_001) });
    assert.equal(big.status, 413);
    assert.equal((big.body as ErrorBody).error.code, "E_BAD_REQUEST");

    const arr = await sendReq(`${base}/mission/api/missions/m1/canvas-state`, { method: "POST", body: "[]" });
    assert.equal(arr.status, 400);
    assert.equal((arr.body as ErrorBody).error.code, "E_BAD_REQUEST");
  });
});

test("pin: fast/api.ts", async () => {
  const deps: FastApiDeps = {
    owner: () => "ana",
    read: () => ({ mode: "off", readings: "off", daily_cap_usd: 1 }),
    write: () => {},
    agreement: () => null,
    today: () => ({ decisions: 0, avgMs: 0, costUsd: 0, fellBack: 0 }),
    audit: () => {},
  };
  await withServer((req, res) => handleFast(deps, req, res), async (base) => {
    const bad = await sendReq(`${base}/mission/api/fast/settings`, { method: "POST", body: "{bad" });
    assert.equal(bad.status, 400);
    assert.equal((bad.body as ErrorBody).error.code, "E_BAD_REQUEST");

    const big = await sendReq(`${base}/mission/api/fast/settings`, { method: "POST", body: "x".repeat(16_001) });
    assert.equal(big.status, 400);
    assert.equal((big.body as ErrorBody).error.code, "E_BAD_REQUEST");
  });
});

test("pin: learn/plan_journal_http.ts", async () => {
  const store = {} as unknown as PlanJournalStore;
  await withServer((req, res) => handlePlannerHttp(store, req, res), async (base) => {
    const big = await sendReq(`${base}/mission/api/planner/lessons/delete`, { method: "POST", body: "x".repeat(16_385) });
    assert.equal(big.status, 400);
    assert.equal((big.body as ErrorBody).error.code, "E_BAD_REQUEST");
  });
});

test("pin: learn/health_http.ts", async () => {
  await withServer((req, res) => handleSkillHealthHttp(null, req, res), async (base) => {
    const r = await sendReq(`${base}/mission/api/skills/health`, { method: "POST" });
    assert.equal(r.status, 405);
    assert.equal(r.headers.get("allow"), "GET");
  });
});

test("pin: memory/memory_http.ts", async () => {
  const secret = "sk-1234567890abcdef123456";
  const view: MemoryReadView = {
    async items() { throw new Error(`db failed with ${secret}`); },
    async notes() { return []; },
    async skills() { return []; },
    async changes() { return []; },
    async lessons() { return []; },
    async workflows() { return []; },
  };
  await withServer((req, res) => handleMemoryHttp(view, req, res), async (base) => {
    const m = await sendReq(`${base}/mission/api/memory/items`, { method: "POST" });
    assert.equal(m.status, 405);
    assert.equal(m.headers.get("allow"), "GET");

    const errRes = await sendReq(`${base}/mission/api/memory/items`);
    assert.equal(errRes.status, 500);
    const msg = (errRes.body as ErrorBody).error.message;
    assert.ok(msg.includes("[REDACTED]"));
    assert.ok(!msg.includes(secret));
  });
});

test("pin: web/routes.ts", async () => {
  let failList = false;
  const service = {
    async listMissions() {
      if (failList) throw new MissionWebError("E_TIMEOUT", "timed out", true);
      return [];
    },
    async getPlan() { return null; },
    async createMission() { throw new Error("unused"); },
    async editPlan() { throw new Error("unused"); },
    async startMission() { throw new Error("unused"); },
    async updateMission() { throw new Error("unused"); },
    async stopMission(id: string) {
      return { mission: { mission_id: id } as unknown as MissionRecord };
    },
  } as unknown as MissionWebService;

  const h = createMissionHandler({ service });
  await withServer((req, res) => h.handle(req, res), async (base) => {
    const emptyPatch = await sendReq(`${base}/mission/api/missions/m1`, { method: "PATCH", body: "" });
    assert.equal(emptyPatch.status, 400);
    assert.equal((emptyPatch.body as ErrorBody).error.code, "E_BAD_REQUEST");
    assert.equal(emptyPatch.headers.get("x-content-type-options"), "nosniff");

    const bigPatch = await sendReq(`${base}/mission/api/missions/m1`, { method: "PATCH", body: "x".repeat(256 * 1024 + 1) });
    assert.equal(bigPatch.status, 400);
    assert.equal((bigPatch.body as ErrorBody).error.code, "E_BAD_REQUEST");
    assert.equal(bigPatch.headers.get("x-content-type-options"), "nosniff");

    const stopEmpty = await sendReq(`${base}/mission/api/m1/stop`, { method: "POST", headers: { "trellis-login": "ana" }, body: "" });
    assert.equal(stopEmpty.status, 200);

    failList = true;
    const timeoutRes = await sendReq(`${base}/mission/api/missions`);
    assert.equal(timeoutRes.status, 504);
    assert.equal((timeoutRes.body as ErrorBody).error.code, "E_TIMEOUT");
    assert.equal((timeoutRes.body as ErrorBody).error.retryable, true);
  });
});

test("pin: minionui/ui.ts", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "mission-http-test-"));
  try {
    const ui = createMinionUi({ stateDir, join: async () => ({ state: "none" }) });
    await withServer((req, res) => ui.handle(req, res), async (base) => {
      const big = await sendReq(`${base}/mission/api/minion/canvas`, { method: "POST", body: "x".repeat(64 * 1024 + 1) });
      assert.equal(big.status, 400);
      assert.equal(big.headers.get("x-content-type-options"), "nosniff");

      const bad = await sendReq(`${base}/mission/api/minion/canvas`, { method: "POST", body: "{bad" });
      assert.equal(bad.status, 400);
      assert.equal(bad.headers.get("x-content-type-options"), "nosniff");
    });
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("pin: openapp/api.ts", async () => {
  const openApp = {
    async open() { throw new OpenAppError("E_UNREACHABLE", 502, "down", "p-1"); },
  } as unknown as OpenAppService;
  await withServer((req, res) => handleOpenApp({ openApp, owner: () => "ana" }, req, res), async (base) => {
    const bad = await sendReq(`${base}/mission/api/missions/m1/open-app`, { method: "POST", body: "{bad" });
    assert.equal(bad.status, 400);
    assert.equal((bad.body as ErrorBody).error.code, "E_BAD_REQUEST");

    const unreach = await sendReq(`${base}/mission/api/missions/m1/open-app`, { method: "POST", body: "{}" });
    assert.equal(unreach.status, 502);
    assert.equal((unreach.body as ErrorBody).error.code, "E_UNREACHABLE");
    assert.equal((unreach.body as ErrorBody).error.pane_id, "p-1");
  });
});

test("pin: bad JSON -> 400 E_BAD_REQUEST across route handlers", async () => {
  const loginHdr = { "trellis-login": "ana" };

  // trust/recommend.ts
  await withServer(
    (req, res) => handleRecommendation({ append: async () => [], steer: () => {}, now: () => new Date() }, req, res),
    async (base) => {
      const r = await sendReq(`${base}/mission/api/m1/recommendations/r1/done`, { method: "POST", headers: loginHdr, body: "{bad" });
      assert.equal(r.status, 400);
      assert.equal((r.body as ErrorBody).error.code, "E_BAD_REQUEST");
    },
  );

  // chat/minion_agents.ts
  const minionAgents = createMinionAgentsHttp({ tasks: async () => [], steer: async () => ({}) });
  await withServer((req, res) => minionAgents(req, res), async (base) => {
    const r = await sendReq(`${base}/mission/api/minion/steer`, { method: "POST", body: "{bad" });
    assert.equal(r.status, 400);
    assert.equal((r.body as ErrorBody).error.code, "E_BAD_REQUEST");
  });

  // team/api.ts
  await withServer((req, res) => handleTeam({ team: {} as unknown as Team }, req, res), async (base) => {
    const r = await sendReq(`${base}/mission/api/team`, { method: "PUT", body: "{bad" });
    assert.equal(r.status, 400);
    assert.equal((r.body as ErrorBody).error.code, "E_BAD_REQUEST");
  });

  // terminal/api.ts
  await withServer(
    (req, res) => handleTerminal({ terminal: {} as unknown as TerminalService, owner: () => "ana" }, req, res),
    async (base) => {
      const r = await sendReq(`${base}/mission/api/terminal`, { method: "POST", body: "{bad" });
      assert.equal(r.status, 400);
      assert.equal((r.body as ErrorBody).error.code, "E_BAD_REQUEST");
    },
  );

  // rules/api.ts
  await withServer((req, res) => handleRules({ drafts: {} as unknown as Drafts }, req, res), async (base) => {
    const r = await sendReq(`${base}/mission/api/rules/draft`, { method: "PUT", headers: loginHdr, body: "{bad" });
    assert.equal(r.status, 400);
    assert.equal((r.body as ErrorBody).error.code, "E_BAD_REQUEST");
  });

  // judge/confirm.ts
  const judge = new GoalJudge({ missions: {} as unknown as JudgeMissionsPort, append: async () => [] });
  await withServer((req, res) => handleJudgeHttp(judge, req, res), async (base) => {
    const r = await sendReq(`${base}/mission/api/m1/confirm`, { method: "POST", headers: loginHdr, body: "{bad" });
    assert.equal(r.status, 400);
    assert.equal((r.body as ErrorBody).error.code, "E_BAD_REQUEST");
  });

  // trust/api.ts
  await withServer((req, res) => handleMode({ modes: {} as unknown as Modes }, req, res), async (base) => {
    const r = await sendReq(`${base}/mission/api/m1/mode`, { method: "POST", headers: loginHdr, body: "{bad" });
    assert.equal(r.status, 400);
    assert.equal((r.body as ErrorBody).error.code, "E_BAD_REQUEST");
  });

  // assist/api.ts
  await withServer(
    (req, res) => handleAssist(req, res, { assist: {} as unknown as Assist, owner: () => "ana" }),
    async (base) => {
      const r = await sendReq(`${base}/mission/api/assist`, { method: "POST", body: "{bad" });
      assert.equal(r.status, 400);
      assert.equal((r.body as ErrorBody).error.code, "E_BAD_REQUEST");
    },
  );

  // chat/api.ts
  const chat = new MissionChat({
    append: async () => [],
    fleet: {} as unknown as ChatFleetPort,
    tasks: { get: () => null, list: () => [], create: async () => ({ task: { task_id: "t1" } }) } as unknown as ChatTasksPort,
    approvals: {} as unknown as ChatApprovalsPort,
    alerts: { context: () => ({}), observe: async () => {} } as unknown as Alerts,
  });
  await withServer((req, res) => handleChatHttp(chat, req, res), async (base) => {
    const r = await sendReq(`${base}/mission/api/m1/chat`, { method: "POST", headers: loginHdr, body: "{bad" });
    assert.equal(r.status, 400);
    assert.equal((r.body as ErrorBody).error.code, "E_BAD_REQUEST");
  });

  // welcome/api.ts
  await withServer(
    (req, res) => handleWelcome({ welcome: {} as unknown as Welcome, flow: { get: async () => ({} as FlowState) }, owner: () => "ana" }, req, res),
    async (base) => {
      const r = await sendReq(`${base}/mission/api/welcome`, { method: "PUT", body: "{bad" });
      assert.equal(r.status, 400);
      assert.equal((r.body as ErrorBody).error.code, "E_BAD_REQUEST");
    },
  );
});

test("pin: wrong method shapes across traces, backup, updates, voice, kanban", async () => {
  // traces/api.ts
  await withServer((req, res) => handleTraces({}, req, res), async (base) => {
    const r = await sendReq(`${base}/mission/api/traces`, { method: "POST" });
    assert.equal(r.status, 400);
    assert.deepEqual(r.body, { error: "E_BAD_REQUEST", message: "method not allowed" });
  });

  // backup/api.ts
  await withServer((req, res) => handleBackup({ call: async () => ({}) }, req, res), async (base) => {
    const r = await sendReq(`${base}/mission/api/backup`, { method: "POST" });
    assert.equal(r.status, 405);
    assert.deepEqual(r.body, { ok: false, error: "method not allowed" });
  });

  // updates/api.ts
  await withServer((req, res) => handleUpdates({ rollout: {} as unknown as UpdateRollout }, req, res), async (base) => {
    const r = await sendReq(`${base}/mission/api/updates`, { method: "DELETE" });
    assert.equal(r.status, 405);
    assert.deepEqual(r.body, { ok: false, error: "method not allowed" });
  });

  // voice/server.ts
  const voice = createVoiceServer();
  try {
    await withServer((req, res) => voice.http(req, res), async (base) => {
      const r = await sendReq(`${base}/mission/api/voice/status`, { method: "POST" });
      assert.equal(r.status, 405);
      assert.equal((r.body as ErrorBody).error.code, "E_BAD_REQUEST");
      assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    });
  } finally {
    await voice.close();
  }

  // kanban/api.ts
  const projection = {
    onChange: () => () => {},
    missions: () => [],
    board: () => ({} as KanbanBoard),
    minionBoard: () => ({} as KanbanBoard),
  } as unknown as KanbanProjection;
  const kanban = createKanbanHandler({ projection });
  try {
    await withServer((req, res) => kanban.handle(req, res), async (base) => {
      const r = await sendReq(`${base}/mission/api/kanban`, { method: "POST" });
      assert.equal(r.status, 405);
      assert.equal((r.body as ErrorBody).error.code, "E_BAD_REQUEST");
    });
  } finally {
    kanban.close();
  }
});
