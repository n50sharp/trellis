// Learn wiring, split out of wire_learn.ts (N16b): the Learn API capture ports (pane/src/driver/netcapture.ts on the pane's CDP
// session, or the add-on's capture), where raw captures are kept (the core blob store, else <state>/learn-api/, purged after 7 days),
// and the reads exploring keeps as learned ops.
// Design: docs/learn-mode.md. Specification: PRD E16-S20 (learned ops).

import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { SKILL_FILE, SHARED_SKILLS_ENV, type AppOp } from "@trellis/skills";
import { ApiLearnService, API_CAPTURE_KEEP_MS, LearnService, type ApiCall, type ApiCaptureHandle, type ApiLearnPorts, type LearnPanePort } from "../../mission/src/learn/index.ts";
import { type SeedList } from "../../mission/src/learn/seed.ts";
import { tryTool, type ToolClient, type ToolMemory, type ToolTried } from "../../mission/src/learn/tool_way.ts";
import { EXPLORE_DEFAULT_MS } from "../../mission/src/learn/explore.ts";
import { type ObjectiveSurface } from "../../mission/src/learn/objective.ts";
import { siteStateKeeper } from "../../mission/src/learn/site_state.ts";
import type { ExploreEnded } from "../../mission/src/assist/explore_chat.ts";
import { NetCapture, type NetSession } from "../../pane/src/driver/netcapture.ts";
import { callOp, type OpFetch, type OpLike } from "../../pane/src/driver/op_call.ts";
import { synthesizeOps, type SynthCall, type SynthStep } from "../../mission/src/learn/ops_synth.ts";
import { exampleArgs } from "../../mission/src/learn/ops_verify.ts";
import { LearnOpsService } from "../../mission/src/learn/ops_review.ts";
import { learnedOpsFromSkills } from "./panes.ts";
import type { BrowserExtService } from "../../mission/src/browserext/service.ts";
import { type RunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { nodeLearnedOps } from "../../pane/src/controller/app_ops.ts";
import { makeCoreFetch } from "../../agent-runtime/src/fetch.ts";
import { sharedSkillsDir } from "./skills_home.ts";
import { apiLearnApprove, type LearnPaneController, type ToolAccess } from "./learn_tool_access.ts";
import type { LearnWiringOptions } from "./wire_learn.ts";


export const sha256 = (b: Uint8Array | string): string => createHash("sha256").update(b).digest("hex");

export function skillsRootDir(stateDir: string): string {
  return process.env[SHARED_SKILLS_ENV] || sharedSkillsDir(stateDir);
}

export let cachedEnvEgress: { endpoint: string; fetch: OpFetch } | null = null;
export function resolveEgressFetch(override?: OpFetch): OpFetch | undefined {
  if (override) return override;
  const fromNode = nodeLearnedOps()?.egressFetch;
  if (fromNode) return fromNode;
  const endpoint = process.env.TRELLIS_CORE_SOCKET?.trim();
  if (!endpoint) return undefined;
  if (!cachedEnvEgress || cachedEnvEgress.endpoint !== endpoint) {
    const f = makeCoreFetch(endpoint, "web", "tool");
    cachedEnvEgress = {
      endpoint,
      fetch: async (url, init) => {
        const r = await f(url, { method: init.method, ...(init.headers ? { headers: init.headers } : {}), ...(init.signal ? { signal: init.signal } : {}) } as never);
        return { status: r.status, headers: { get: (n: string) => r.headers.get(n) }, text: () => r.text() };
      },
    };
  }
  return cachedEnvEgress.fetch;
}

// ---- the reads seen while exploring are KEPT -------------------------------------------------------------------------------
export interface KeepReadsDeps {
  sessionId: string;
  paneId: string;
  app: Parameters<typeof synthesizeOps>[0]["app"];
  /** The data calls seen while exploring, and the steps they followed. */
  calls: SynthCall[];
  steps: SynthStep[];
  approvedOrigins?: string[];
  /** The page of this pane, in which each read is checked once. */
  page: ConstructorParameters<typeof LearnOpsService>[0]["ports"]["page"];
  /** Where the app's driver skill already lives, so new reads are merged into it. */
  skillsDir: string;
  /** Sends the new version of the driver skill to the change check. */
  propose: ConstructorParameters<typeof LearnOpsService>[0]["ports"]["propose"];
  audit?: ConstructorParameters<typeof LearnOpsService>[0]["ports"]["audit"];
  egressFetch?: OpFetch | undefined;
  now?: () => number;
  paceMs?: number;
}

/**
 * Turns the data calls seen while exploring into read operations, checks each once, and saves the ones that work as the app's driver skill
 * (SKILL.md with `read_ops`, one ops/*.json each) through the change check. One function for the end of the live explore session and for the
 * bench. Nothing here names an app.
 */
export async function keepExploredReads(d: KeepReadsDeps): Promise<NonNullable<ExploreEnded["ops"]>> {
  const ops = new LearnOpsService({
    paceMs: d.paceMs,
    ...(d.egressFetch ? { egressFetch: d.egressFetch } : {}),
    now: d.now ?? Date.now,
    ports: {
      page: d.page,
      existing: async (name) => {
        const dirPath = path.join(d.skillsDir, name);
        const files: Array<{ path: string; content: string }> = [];
        try {
          files.push({ path: SKILL_FILE, content: await fs.readFile(path.join(dirPath, SKILL_FILE), "utf8") });
        } catch {
          return null;
        }
        try {
          for (const f of (await fs.readdir(path.join(dirPath, "ops"))).sort()) {
            if (f.endsWith(".json")) files.push({ path: `ops/${f}`, content: await fs.readFile(path.join(dirPath, "ops", f), "utf8") });
          }
        } catch {
          // no ops yet
        }
        return { files };
      },
      propose: d.propose,
      audit: d.audit ?? (async () => undefined),
    },
  });
  const rev = await ops.begin({
    session_id: d.sessionId,
    pane_id: d.paneId,
    app: d.app,
    reason: "kheira",
    calls: d.calls,
    steps: d.steps,
    ...(d.approvedOrigins && d.approvedOrigins.length > 0 ? { approvedOrigins: d.approvedOrigins } : {}),
  });
  const working = rev.ops.filter((op) => op.verify.state === "works");
  let savedOk = false;
  let savedMessage: string | undefined;
  if (working.length > 0) {
    for (const op of working) ops.decide(rev.id, op.id, { action: "keep" });
    try {
      savedMessage = (await ops.save(rev.id)).saved?.message;
      savedOk = true;
    } catch {
      savedOk = false;
    }
  }
  return {
    kept: savedOk ? working.map((op) => ({ name: op.id, title: op.title, ...(op.control ? { control: op.control } : {}) })) : [],
    review_id: rev.id,
    total: rev.ops.length,
    ...(savedMessage ? { savedMessage } : {}),
    ...(working.length > 0 && !savedOk ? { saveFailed: true } : {}),
  };
}

// ---- what exploring reaches the app with, besides clicks --------------------------------------------------------
export interface ExploreReachDeps {
  app: Parameters<typeof synthesizeOps>[0]["app"];
  sessionId: string;
  /** The app's own tool client; none = no tool is tried. */
  toolClient: () => ToolClient | undefined;
  /** The seed list: every READ tool of it is tried once up front, the ones that need no value first, so what the app answers fills the inputs of the next. */
  seed?: () => SeedList | undefined;
  /** The most time the up-front tool tests may take (default 2 minutes). */
  toolBudgetMs?: number;
  /** The page, for the app's own reads; none = no read is tried. */
  page: { send: (method: string, params?: Record<string, unknown>) => Promise<unknown> } | undefined;
  /** The data calls seen so far while exploring, and the steps they followed. */
  live: () => { calls: SynthCall[]; steps: SynthStep[] } | undefined;
  approvedOrigins?: () => string[];
  /** Read operations kept from earlier sessions (a folder of skills). */
  skillsDir?: string;
  egressFetch?: OpFetch | undefined;
}

/**
 * Sets `tool` (a read tool of the app is called once; a change tool never) and `read` (a kept or just-seen read operation, or the app's own
 * safe GET from the seed evidence) on an exploring surface. One function for the live explore session (the sweep) and for the bench, so the
 * bench measures what the product does. Nothing here names an app.
 */
export function wireExploreReach(objectives: ObjectiveSurface, d: ExploreReachDeps): void {
  // With the pane's own page the pass copies the site's saved state and puts it back (the live session sets its own, taken at the start)
  const page = d.page;
  if (page && !objectives.savedState) objectives.savedState = siteStateKeeper(() => page, d.app.origin);
  // The app's read tools are tried once each, up front: what one answers (an id, a callsign) fills the same-named input of the next
  const mem: ToolMemory = new Map();
  const tried = new Map<string, ToolTried>();
  let primed: Promise<void> | undefined;
  const prime = (): Promise<void> =>
    (primed ??= (async () => {
      const client = d.toolClient();
      const items = (d.seed?.()?.items ?? []).filter((i) => i.tool && i.kind === "read");
      if (!client || items.length === 0) return;
      const stop = Date.now() + (d.toolBudgetMs ?? 120_000);
      const at = new Map<string, number>();
      for (let round = 0; round < 3; round++) {
        let any = false;
        for (const it of items) {
          if (Date.now() > stop) return;
          const was = tried.get(it.name);
          if (was && (was.way || !was.retry)) continue;
          if (at.get(it.name) === mem.size) continue;
          at.set(it.name, mem.size);
          tried.set(it.name, await tryTool(client, it, mem).catch((e): ToolTried => ({ why: (e as Error)?.message ?? "the call failed" })));
          any = true;
        }
        if (!any) break;
      }
    })());
  objectives.tool = async (item) => {
    const client = d.toolClient();
    if (!client) return undefined;
    if (item.kind === "read") {
      await prime();
      const done = tried.get(item.name);
      if (done) return done;
    }
    return tryTool(client, item, mem);
  };
  const opsLoader = d.skillsDir ? learnedOpsFromSkills({ skillsDir: d.skillsDir, ...(d.egressFetch ? { egressFetch: d.egressFetch } : {}), ttlMs: 0 }) : undefined;
  objectives.read = async (item) => {
    const page = d.page;
    if (!page) return undefined;
    const paneUrl = `${new URL(d.app.origin).origin}/`;
    await opsLoader?.refresh();
    const storedOps = opsLoader?.ops(d.app.origin) ?? [];
    const snap = d.live();
    const liveOps = snap && snap.calls.length > 0
      ? synthesizeOps({ app: d.app, session_id: d.sessionId, calls: snap.calls, steps: snap.steps, approvedOrigins: d.approvedOrigins?.() ?? [] }).candidates.map((c) => c.op as unknown as OpLike)
      : [];
    const allOps = [...storedOps, ...liveOps];
    const needle = `${item.name} ${item.detail ?? ""} ${item.evidence ?? ""}`.toLowerCase();
    const tokens = needle.split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
    const matched = allOps.find((op) => {
      const hay = `${op.name} ${op.description ?? ""} ${op.request?.url ?? ""}`.toLowerCase();
      return tokens.some((tok) => hay.includes(tok));
    });
    if (matched) {
      const r = await callOp({ send: page.send as never, paneUrl, ...(d.egressFetch ? { egressFetch: d.egressFetch } : {}) }, matched, exampleArgs(matched as unknown as AppOp));
      if (r.ok && r.data !== undefined) return { data: r.data };
    }
    // App's own safe read from seed evidence (same-origin GET path, no {{slots}})
    const ev = item.evidence ?? "";
    const m = /(?:GET\s+)?(\/[A-Za-z0-9_./-]+(?:\?[A-Za-z0-9_=&.-]+)?)/.exec(ev);
    if (m?.[1] && !m[1].includes("{{")) {
      const tempOp: OpLike = {
        kind: "http",
        name: item.name.replace(/[^a-z0-9_-]+/gi, "_").toLowerCase(),
        description: item.detail ?? item.name,
        auth: "pane-profile",
        params: {},
        request: { method: "GET", url: m[1] },
        response: { format: "json" },
        checks: [{ status: 200 }],
      };
      const r = await callOp({ send: page.send as never, paneUrl }, tempOp, {});
      if (r.ok && r.data !== undefined) return { data: r.data };
    }
    return undefined;
  };
}

/** Raw capture store: <stateDir>/learn-api/<session>.json (0600), purged after 7 days. */
export async function purgeCaptures(dir: string, now: number): Promise<void> {
  let names: string[] = [];
  try {
    names = await fs.readdir(dir);
  } catch {
    return;
  }
  for (const n of names) {
    if (!n.endsWith(".json")) continue;
    const f = path.join(dir, n);
    try {
      const st = await fs.stat(f);
      if (now - st.mtimeMs > API_CAPTURE_KEEP_MS) await fs.rm(f, { force: true });
    } catch {
      // gone already
    }
  }
}

/** What the Learn API capture needs from the learn wiring. */
export interface ApiCaptureOptions extends Pick<LearnWiringOptions, "mode" | "capMs" | "closePollMs" | "blobPut" | "append"> {
  ctl: LearnPaneController;
  ext: BrowserExtService | null;
  panes: LearnPanePort;
  service: LearnService;
  approvals: RunApprovals;
  stateDir: string;
  now: () => number;
  cardMachine: string;
  tools: ToolAccess;
}

/** The Learn API service of one learn wiring and its capture ports; dispose stops the closed-pane polls. */
export function createApiCapture(o: ApiCaptureOptions) {
  const { ctl, ext, panes, service, approvals, stateDir, now, cardMachine } = o;
  const { approveHostFor, addonDisconnected, edgeGoneError, askTab } = o.tools;
  const dir = path.join(stateDir, "learn-api");
  const polls = new Set<ReturnType<typeof setInterval>>();
  void purgeCaptures(dir, now());

  const preapprovedApi = new Set<string>();
  const baseApiApprove = apiLearnApprove(approvals, { minion: cardMachine, mission: () => approvals.currentMode()?.mission_id });
  const ports: ApiLearnPorts = {
    mode: o.mode ?? (() => approvals.currentMode()?.mode),
    machine: () => cardMachine,
    app: (paneId) => panes.app(paneId),
    approve: async (req) => {
      if (preapprovedApi.delete(req.pane_id)) return { approved: true };
      return baseApiApprove(req);
    },
    // An add-on tab is asked before the card; the capture opens after the owner's yes (askTab)
    probe: async (p) => {
      const r = await askTab(p.pane_id);
      return r.late ? { late: r.late } : undefined;
    },
    async openCapture(p): Promise<ApiCaptureHandle> {
      if (ext?.isExtId(p.pane_id)) {
        const startedAt = now();
        let seen = 0;
        const calls: ApiCall[] = [];
        try {
          await ext.startNetCapture(
            p.pane_id,
            p.origin,
            (c) => {
              seen++;
              const call = c as unknown as ApiCall;
              calls.push(call);
              p.onCall(call);
            },
            p.onClosed,
          );
        } catch (e) {
          // A start that timed out can still finish in the add-on, and with no handle nothing else stops it, so an old
          // add-on refused every later run on that tab until a reload. Send the stop now, not awaited: the reply is not held up.
          void ext.stopNetCapture(p.pane_id).catch(() => {});
          if (addonDisconnected(p.pane_id)) throw edgeGoneError(panes.app(p.pane_id)?.name);
          throw e;
        }
        return {
          async stop() {
            const res = await ext.stopNetCapture(p.pane_id);
            return {
              origin: p.origin,
              started_at: startedAt,
              stopped_at: now(),
              seen: typeof res?.seen === "number" ? res.seen : seen,
              dropped: (res?.dropped as Record<string, number>) ?? {},
              calls: Array.isArray(res?.calls) ? (res.calls as ApiCall[]) : calls,
            };
          },
          counts: () => ({ seen, kept: calls.length, dropped: {}, writes: calls.filter((c) => c.write).length }),
        };
      }
      const pane = ctl.get(p.pane_id);
      if (!pane) throw new Error("pane is closed");
      if (typeof pane.page.on !== "function") throw new Error("this pane cannot be listened to");
      const approveHost = p.anyMode === true ? approveHostFor(p.pane_id, p.origin, p.onApprovedOrigin) : undefined;
      const cap = new NetCapture(pane.page as NetSession, { origin: p.origin, now, ...(approveHost ? { approveHost } : {}), onCall: (c) => p.onCall(c as unknown as ApiCall) });
      await cap.start();
      // the pane controller has no close event for a pane: look now and then, so a closed app ends the session
      const poll = setInterval(() => {
        if (!ctl.get(p.pane_id)) p.onClosed();
      }, o.closePollMs ?? 5_000);
      poll.unref?.();
      polls.add(poll);
      return {
        async stop() {
          clearInterval(poll);
          polls.delete(poll);
          return (await cap.stop()) as never;
        },
        counts: () => cap.counts(),
      };
    },
    async saveCapture(id, doc) {
      const stamp = now();
      const expires = new Date(stamp + API_CAPTURE_KEEP_MS).toISOString();
      const bytes = Buffer.from(JSON.stringify({ ...(doc as Record<string, unknown>), expires_at: expires }), "utf8");
      const hash = sha256(bytes);
      if (o.blobPut) {
        try {
          const ref = await o.blobPut(bytes, "application/json");
          return { ref: ref.startsWith("sha256:") ? ref : `sha256:${ref}`, sha256: hash, bytes: bytes.length, expires_at: expires };
        } catch {
          // the blob store refused (too big, core down): keep it on this machine instead of losing the capture
        }
      }
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      const file = path.join(dir, `${id.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
      await fs.writeFile(file, bytes, { mode: 0o600 });
      await purgeCaptures(dir, stamp);
      return { ref: `file:learn-api/${path.basename(file)}`, sha256: hash, bytes: bytes.length, expires_at: expires };
    },
    async audit(kind, payload) {
      // counts and hashes only (apilearn.ts): the core ledger knows the learn_api_* kinds (core/internal/events)
      await o.append([{ kind, payload, sensitivity: "internal" } as never]);
    },
    steps: (paneId) => service.stepTimeline(paneId),
  };
  const api = new ApiLearnService({ ports, now, capMs: o.capMs ?? EXPLORE_DEFAULT_MS });
  const dispose = (): void => {
    for (const p of polls) clearInterval(p);
    polls.clear();
  };
  return { api, ports, preapprovedApi, dispose };
}
