// /mission/ HTTP routes on the overlord aux canvas socket (spec 009 design decisions 5, 7; scenarios 1, 8;
// schema/v1/aux-api.json mission.create, mission.plan_edit, mission.start; docs/spec/05-design.md 3.5, 11).

import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { MISSION_STATIC_DIR } from "../index.ts";
import {
  MissionWebError,
  type AppRecord,
  type CreateMissionInput,
  type UpdateMissionInput,
  type MissionAppRef,
  type MissionRole,
  type MissionFields,
  type MissionRecord,
  type MissionWebService,
  type PlanStep,
  type TimeWindow,
} from "./types.ts";

const DEFAULT_THEME_DIR = path.resolve(
  fileURLToPath(new URL("../../../canvas/static/theme", import.meta.url)),
);

const MAX_JSON_BODY_BYTES = 256 * 1024;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
};

const ERROR_STATUS_MAP: Record<string, number> = {
  E_BAD_REQUEST: 400,
  E_UNAUTHENTICATED: 401,
  E_FORBIDDEN: 403,
  E_POLICY_FORBID: 403,
  E_NOT_FOUND: 404,
  E_CONFLICT: 409,
  E_UNAVAILABLE: 503,
  E_TIMEOUT: 504,
};

import { handleChanges, type ChangesDeps } from "../changes/api.ts";
import { handleMode, type ModeApiDeps } from "../trust/api.ts";
import { handleRecommendation } from "../trust/recommend.ts";
import { handleAudit, type AuditDeps } from "../trust/audit.ts";
import { handleWelcome, type WelcomeApiDeps } from "../welcome/api.ts";
import { resolveReleaseVersion, type VersionInfo, type VersionResolverOptions } from "./version.ts";
import { nodeContextMeter, type ContextMeterPort } from "./context_meter.ts";
import { sendStaticFile } from "./static_send.ts";
import type { LeftoversService } from "../cleanup/types.ts";

const FLOW_PAGES: Record<string, string> = {
  welcome: "/mission/static/welcome.html",
  mission: "/mission/static/mission-setup.html",
  team: "/mission/static/team.html",
  join: "/mission/static/join.html",
  operate: "/mission/static/operate.html",
};

/** Trust service the mission service may carry (spec 012); the trust routes answer 503 without it. */
type TrustService = { mode?: ModeApiDeps; recommendations?: Parameters<typeof handleRecommendation>[0]; audit?: AuditDeps };

/** The node's selected mission (what an attached browser tab joins); bound late on the service by wire_services. */
export interface MissionSelection {
  get(): { id: string; name: string } | null;
  select(missionId: string | null): Promise<void> | void;
}

// Card t_b9f80752 (D5): the meter lives in context_meter.ts; the node has ONE (nodeContextMeter), fed by api.ts.
export { createContextMeter, nodeContextMeter } from "./context_meter.ts";
export type { ContextMeterPort, ContextUsage } from "./context_meter.ts";

export interface MountMissionRoutesOptions {
  /** Context meter port; default: the service's, else the node's own meter (never 503 on a running node). */
  contextMeter?: ContextMeterPort;
  service?: MissionWebService | null;
  getService?: () => MissionWebService | null | undefined;
  staticDir?: string;
  themeDir?: string;
  /** change_proposals store port (T149); GET /mission/api/changes answers 503 without it. */
  changes?: ChangesDeps;
  /** Welcome and flow ports (spec 015): serves GET /mission/api/flow and /mission/api/welcome and forwards /mission by step. */
  welcome?: WelcomeApiDeps;
  /** Release version resolver override for GET /mission/api/version (tests). */
  version?: VersionResolverOptions | (() => Promise<VersionInfo> | VersionInfo);
}

export interface MountedMissionRoutes {
  setService(service: MissionWebService | null): void;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(raw);
}

function sendError(
  res: http.ServerResponse,
  status: number,
  code: string,
  message: string,
  retryable = false,
): void {
  sendJson(res, status, { error: { code, message, retryable } });
}

function sendServiceError(res: http.ServerResponse, err: unknown): void {
  if (err && typeof err === "object" && "code" in err && typeof (err as { code: unknown }).code === "string") {
    const code = (err as { code: string }).code;
    const status = ERROR_STATUS_MAP[code] ?? 500;
    const message = err instanceof Error ? err.message : code;
    const retryable = "retryable" in err && typeof (err as { retryable: unknown }).retryable === "boolean"
      ? (err as { retryable: boolean }).retryable
      : status >= 500;
    sendError(res, status, code, message, retryable);
    return;
  }
  const message = err instanceof Error ? err.message : "internal error";
  sendError(res, 500, "E_INTERNAL", message, false);
}

function serveStaticFile(
  rootDir: string,
  relPath: string,
  req: http.IncomingMessage,
  res: http.ServerResponse,
): void {
  const cleanRel = relPath === "" || relPath === "/" ? "index.html" : relPath.replace(/^\/+/, "");
  if (!cleanRel || cleanRel.includes("\0")) {
    sendError(res, 404, "E_NOT_FOUND", "not found");
    return;
  }
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, cleanRel);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    sendError(res, 403, "E_FORBIDDEN", "forbidden");
    return;
  }

  let st: fs.Stats;
  try {
    st = fs.statSync(resolvedTarget);
  } catch {
    sendError(res, 404, "E_NOT_FOUND", "not found");
    return;
  }
  if (!st.isFile()) {
    sendError(res, 404, "E_NOT_FOUND", "not found");
    return;
  }

  const ext = path.extname(resolvedTarget).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
  // R82-C4: ETag/304 and gzip live in static_send.ts.
  if (!sendStaticFile(req, res, resolvedTarget, contentType)) {
    sendError(res, 404, "E_NOT_FOUND", "not found");
  }
}

async function readJsonBody(req: http.IncomingMessage, allowEmpty = false): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > MAX_JSON_BODY_BYTES) {
      throw new MissionWebError("E_BAD_REQUEST", "request body too large");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    if (allowEmpty) return {};
    throw new MissionWebError("E_BAD_REQUEST", "empty JSON body");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new MissionWebError("E_BAD_REQUEST", "invalid JSON body");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new MissionWebError("E_BAD_REQUEST", "JSON body must be an object");
  }
  return parsed as Record<string, unknown>;
}

function readTrellisLogin(req: http.IncomingMessage): string | null {
  // Trust Trellis-Login only as display text (set by the overlord core front door).
  const raw = req.headers["trellis-login"];
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

function asOptionalString(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asStringList(v: unknown, field: string): string[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) {
    throw new MissionWebError("E_BAD_REQUEST", `${field} must be an array of strings`);
  }
  const out: string[] = [];
  for (const item of v) {
    if (typeof item !== "string") {
      throw new MissionWebError("E_BAD_REQUEST", `${field} entries must be strings`);
    }
    const trimmed = item.trim();
    if (trimmed.length > 0) out.push(trimmed);
  }
  return out;
}

function parseRoles(v: unknown): MissionRole[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) throw new MissionWebError("E_BAD_REQUEST", "roles must be an array");
  const out: MissionRole[] = [];
  for (const item of v) {
    const r = item as Record<string, unknown> | null;
    const name = asOptionalString(r?.name);
    const does = asOptionalString(r?.does);
    if (!name || !does) throw new MissionWebError("E_BAD_REQUEST", "roles entries need name and does");
    out.push({ name, does });
  }
  return out;
}

function parseAppRefs(v: unknown): MissionAppRef[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) {
    throw new MissionWebError("E_BAD_REQUEST", "apps must be an array");
  }
  const out: MissionAppRef[] = [];
  for (const item of v) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed.length > 0) out.push(trimmed);
      continue;
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new MissionWebError("E_BAD_REQUEST", "app entries must be strings or objects");
    }
    const obj = item as Record<string, unknown>;
    const appId = asOptionalString(obj.app_id);
    const source = obj.source;
    if (!appId || (source !== "web" && source !== "desktop")) {
      throw new MissionWebError("E_BAD_REQUEST", "app object requires app_id and source (web|desktop)");
    }
    const rec: AppRecord = { app_id: appId, source };
    const name = asOptionalString(obj.name);
    if (name) rec.name = name;
    const origin = asOptionalString(obj.origin);
    if (origin) rec.origin = origin;
    const command = asOptionalString(obj.command);
    if (command) rec.command = command;
    out.push(rec);
  }
  return out;
}

function parseTimeWindow(v: unknown): TimeWindow | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "object" || Array.isArray(v)) {
    throw new MissionWebError("E_BAD_REQUEST", "time_window must be an object");
  }
  const obj = v as Record<string, unknown>;
  const win: TimeWindow = {};
  const from = asOptionalString(obj.from);
  const to = asOptionalString(obj.to);
  const tz = asOptionalString(obj.tz);
  if (from) win.from = from;
  if (to) win.to = to;
  if (tz) win.tz = tz;
  return win.from || win.to || win.tz ? win : undefined;
}

function parseCreateInput(body: Record<string, unknown>): CreateMissionInput {
  const text = asOptionalString(body.text);
  if (!text) {
    throw new MissionWebError("E_BAD_REQUEST", "text must be a non-empty string");
  }
  let name: string | undefined;
  if (body.name !== undefined && body.name !== null) {
    if (typeof body.name !== "string") throw new MissionWebError("E_BAD_REQUEST", "name must be a string");
    const trimmed = body.name.trim();
    if (trimmed.length > 80) throw new MissionWebError("E_BAD_REQUEST", "name must be at most 80 characters");
    if (trimmed) name = trimmed;
  }
  const src =
    body.fields && typeof body.fields === "object" && !Array.isArray(body.fields)
      ? (body.fields as Record<string, unknown>)
      : body;

  const fields: MissionFields = {};
  const objective = asOptionalString(src.objective);
  if (objective) fields.objective = objective;
  const criteria = asStringList(src.success_criteria, "success_criteria");
  if (criteria) fields.success_criteria = criteria;
  const scope = asOptionalString(src.scope);
  if (scope) fields.scope = scope;
  const areaAsset = asOptionalString(src.area_asset);
  if (areaAsset) fields.area_asset = areaAsset;
  const apps = parseAppRefs(src.apps);
  if (apps) fields.apps = apps;
  const timeWindow = parseTimeWindow(src.time_window);
  if (timeWindow) fields.time_window = timeWindow;
  const constraints = asStringList(src.constraints, "constraints");
  if (constraints) fields.constraints = constraints;
  const interests = asStringList(src.interests, "interests");
  if (interests) fields.interests = interests;
  const subObjectives = asStringList(src.sub_objectives, "sub_objectives");
  if (subObjectives) fields.sub_objectives = subObjectives;
  const roles = parseRoles(src.roles);
  if (roles) fields.roles = roles;
  const systems = asStringList(src.systems, "systems");
  if (systems) fields.systems = systems;

  const out: CreateMissionInput = Object.keys(fields).length > 0 ? { text, fields } : { text };
  if (name) out.name = name;
  return out;
}

/** D29: the setup page's edits. Unlike create, an empty list or an empty text is a real change (it clears the field). */
function parseUpdateInput(body: Record<string, unknown>): UpdateMissionInput {
  const out: UpdateMissionInput = {};
  if (body.text !== undefined && body.text !== null) {
    const t = typeof body.text === "string" ? body.text.trim() : "";
    if (!t) throw new MissionWebError("E_BAD_REQUEST", "text must be a non-empty string");
    out.text = body.text;
  }
  if (body.name !== undefined && body.name !== null) {
    if (typeof body.name !== "string") throw new MissionWebError("E_BAD_REQUEST", "name must be a string");
    const trimmed = body.name.trim();
    if (trimmed.length > 80) throw new MissionWebError("E_BAD_REQUEST", "name must be at most 80 characters");
    out.name = trimmed;
  }
  const src =
    body.fields && typeof body.fields === "object" && !Array.isArray(body.fields) ? (body.fields as Record<string, unknown>) : body;
  const fields: MissionFields = {};
  for (const k of ["objective", "scope"] as const) {
    const v = src[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== "string") throw new MissionWebError("E_BAD_REQUEST", `${k} must be a string`);
    fields[k] = v.trim();
  }
  for (const k of ["success_criteria", "constraints", "interests", "sub_objectives", "systems"] as const) {
    const v = asStringList(src[k], k);
    if (v) fields[k] = v;
  }
  const apps = parseAppRefs(src.apps);
  if (apps) fields.apps = apps;
  if (src.time_window === null) (fields as Record<string, unknown>).time_window = null;
  else {
    const tw = parseTimeWindow(src.time_window);
    if (tw) fields.time_window = tw;
  }
  const roles = parseRoles(src.roles);
  if (roles) fields.roles = roles;
  if (Object.keys(fields).length > 0) out.fields = fields;
  if (Object.keys(out).length === 0) throw new MissionWebError("E_BAD_REQUEST", "nothing to change");
  return out;
}

function parsePlanSteps(raw: unknown): PlanStep[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new MissionWebError("E_BAD_REQUEST", "steps must be a non-empty array");
  }
  return raw.map((item, idx) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new MissionWebError("E_BAD_REQUEST", `step ${idx + 1} must be an object`);
    }
    const obj = item as Record<string, unknown>;
    const instruction = asOptionalString(obj.instruction);
    if (!instruction) {
      throw new MissionWebError("E_BAD_REQUEST", `step ${idx + 1} requires instruction`);
    }
    const assignee = asOptionalString(obj.assignee);
    if (!assignee || !/^(minion|capability):.+$/.test(assignee)) {
      throw new MissionWebError(
        "E_BAD_REQUEST",
        `step ${idx + 1} assignee must match minion:<id> or capability:<c>`,
      );
    }
    const rawStepNo = obj.step_no;
    const stepNo =
      typeof rawStepNo === "number" && Number.isInteger(rawStepNo) && rawStepNo >= 1 ? rawStepNo : idx + 1;
    const step: PlanStep = { step_no: stepNo, instruction, assignee };
    const appId = asOptionalString(obj.app_id);
    if (appId) step.app_id = appId;
    const appOrigin = asOptionalString(obj.app_origin);
    if (appOrigin) step.app_origin = appOrigin;
    if (obj.app !== undefined) {
      const parsed = parseAppRefs([obj.app]);
      if (parsed && parsed[0]) step.app = parsed[0];
    }
    if (Array.isArray(obj.criterion_refs)) {
      step.criterion_refs = obj.criterion_refs.filter(
        (n): n is number => typeof n === "number" && Number.isInteger(n),
      );
    }
    const taskId = asOptionalString(obj.task_id);
    if (taskId) step.task_id = taskId;
    return step;
  });
}

function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new MissionWebError("E_BAD_REQUEST", "invalid URL path encoding");
  }
}

function normalizeCreateResult(res: { mission: MissionRecord } | MissionRecord): { mission: MissionRecord } {
  if ("mission" in res && res.mission) {
    return { mission: res.mission };
  }
  return { mission: res as MissionRecord };
}

function isMissionPath(pathname: string): boolean {
  return pathname === "/mission" || pathname.startsWith("/mission/");
}

export function createMissionHandler(options: MountMissionRoutesOptions = {}): {
  handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean>;
  setService(service: MissionWebService | null): void;
} {
  let currentService: MissionWebService | null = options.service ?? null;
  const staticDir = options.staticDir ?? MISSION_STATIC_DIR;
  const themeDir = options.themeDir ?? DEFAULT_THEME_DIR;

  const resolveService = (): MissionWebService => {
    const svc = options.getService ? options.getService() : currentService;
    if (!svc) {
      throw new MissionWebError("E_UNAVAILABLE", "mission service not configured", true);
    }
    return svc;
  };

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
    const parsedUrl = new URL(req.url || "/", "http://mission.local");
    const pathname = parsedUrl.pathname;
    if (!isMissionPath(pathname)) {
      return false;
    }

    try {
      const method = req.method ?? "GET";
      const login = readTrellisLogin(req);
      const actor = login ? `human:${login}` : "overlord";

      if (pathname === "/mission") {
        if (method !== "GET" && method !== "HEAD") {
          sendError(res, 405, "E_BAD_REQUEST", "method not allowed");
          return true;
        }
        res.writeHead(302, { Location: "/mission/" });
        res.end();
        return true;
      }

      // Welcome deps come from options, or late-bound on the service (wire_ui_overlord sets service.welcome).
      const welcome = options.welcome ?? ((options.getService ? options.getService() : currentService) as { welcome?: WelcomeApiDeps } | undefined)?.welcome;

      if (welcome && pathname.startsWith("/mission/api/")) {
        if (await handleWelcome(welcome, req, res)) return true;
      }

      if (welcome && (pathname === "/mission/" || pathname === "/mission/static/setup.html") && (method === "GET" || method === "HEAD")) {
        // Owner 26 Nov: the new flow is the UI; once set up, /mission/ opens the Operation page (old index.html retired as the landing page).
        const flow = await welcome.flow.get(welcome.owner(req) ?? "");
        res.writeHead(302, { Location: FLOW_PAGES[flow.step] ?? FLOW_PAGES.welcome });
        res.end();
        return true;
      }

      // Card T216: before Finish the Operation page forwards to the step the owner is on; after it, every page is reachable.
      if (welcome && pathname === "/mission/static/operate.html" && (method === "GET" || method === "HEAD")) {
        const flow = await welcome.flow.get(welcome.owner(req) ?? "");
        if (flow.step !== "operate") {
          res.writeHead(302, { Location: FLOW_PAGES[flow.step] ?? FLOW_PAGES.welcome });
          res.end();
          return true;
        }
      }

      // The mission picked on the Operation page (card t_88ec307b): attached browser tabs join it. The node binds `selection`
      // late on the service (wire_services), like `welcome`; without it the routes answer 503.
      if (pathname === "/mission/api/selected") {
        const sel = ((options.getService ? options.getService() : currentService) as { selection?: MissionSelection } | undefined)?.selection;
        if (!sel) {
          sendError(res, 503, "E_UNAVAILABLE", "mission selection is not available on this node");
          return true;
        }
        if (method === "GET") {
          sendJson(res, 200, { mission: sel.get() });
          return true;
        }
        if (method === "POST" || method === "PUT") {
          const body = await readJsonBody(req);
          const id = body.mission_id;
          if (id !== null && id !== undefined && typeof id !== "string") throw new MissionWebError("E_BAD_REQUEST", "mission_id must be a string or empty");
          await sel.select(typeof id === "string" && id.trim() ? id.trim() : null);
          sendJson(res, 200, { mission: sel.get() });
          return true;
        }
        sendError(res, 405, "E_BAD_REQUEST", "method not allowed");
        return true;
      }

      if (pathname === "/mission/api/context") {
        if (method !== "GET") {
          sendError(res, 405, "E_BAD_REQUEST", "method not allowed");
          return true;
        }
        const port: ContextMeterPort =
          options.contextMeter ??
          ((options.getService ? options.getService() : currentService) as { contextMeter?: ContextMeterPort } | undefined)?.contextMeter ??
          nodeContextMeter();
        // D5: the mission in view is optional; the meter is one per node and falls back to the node's latest report
        const mission = parsedUrl.searchParams.get("mission")?.trim() ?? "";
        const usage = await port.usage(mission);
        if (!usage) {
          sendError(res, 404, "E_NOT_FOUND", "no agent session for this mission yet");
          return true;
        }
        sendJson(res, 200, { used: usage.used, budget: usage.budget, window: usage.window, model: usage.model });
        return true;
      }

      // R111 (Kheira v1.0.4): leftovers for the agent tool `cleanup` (no page button). GET lists them grouped by machine;
      // POST /clean clears the given ids (dead references freely; a live app only with `approved`; an app the owner opened
      // or a tab he attached only when its id is also in `named`). Bound late on the service as `cleanup`, like `selection`.
      if (pathname === "/mission/api/leftovers" || pathname === "/mission/api/leftovers/clean") {
        const cleanup = ((options.getService ? options.getService() : currentService) as { cleanup?: LeftoversService } | undefined)?.cleanup;
        if (!cleanup) {
          sendError(res, 503, "E_UNAVAILABLE", "clean-up is not available on this node");
          return true;
        }
        if (pathname === "/mission/api/leftovers") {
          if (method !== "GET") {
            sendError(res, 405, "E_BAD_REQUEST", "method not allowed");
            return true;
          }
          sendJson(res, 200, await cleanup.list());
          return true;
        }
        if (method !== "POST") {
          sendError(res, 405, "E_BAD_REQUEST", "method not allowed");
          return true;
        }
        const body = await readJsonBody(req);
        const ids = asStringList(body.ids, "ids");
        if (!ids || ids.length === 0) {
          throw new MissionWebError("E_BAD_REQUEST", "ids must list at least one leftover to clear");
        }
        const named = asStringList(body.named, "named");
        sendJson(res, 200, await cleanup.clean({ ids, by: actor, approved: body.approved === true, ...(named ? { named } : {}) }));
        return true;
      }

      if (pathname === "/mission/api/missions") {
        if (method === "GET") {
          const svc = resolveService();
          const inc = parsedUrl.searchParams.get("include_archived");
          const includeArchived = inc === "1" || inc === "true";
          const raw = await svc.listMissions({ includeArchived });
          const missions = includeArchived ? raw : raw.filter((m) => !m.archived);
          sendJson(res, 200, { login, missions });
          return true;
        }
        if (method === "POST") {
          const svc = resolveService();
          const body = await readJsonBody(req);
          const input = parseCreateInput(body);
          const result = await svc.createMission(input, actor);
          sendJson(res, 201, normalizeCreateResult(result));
          return true;
        }
        sendError(res, 405, "E_BAD_REQUEST", "method not allowed");
        return true;
      }

      if (pathname === "/mission/api/missions/cleanup") {
        if (method !== "POST") {
          sendError(res, 405, "E_BAD_REQUEST", "method not allowed");
          return true;
        }
        const svc = resolveService();
        if (!svc.cleanupMissions) {
          throw new MissionWebError("E_UNAVAILABLE", "mission cleanup not supported", false);
        }
        const body = await readJsonBody(req, true);
        const keep = asStringList(body.keep, "keep");
        const result = await svc.cleanupMissions(keep ? { keep } : {}, actor);
        sendJson(res, 200, result);
        return true;
      }

      if (pathname === "/mission/api/missions/delete-archived") {
        if (method !== "POST") {
          sendError(res, 405, "E_BAD_REQUEST", "method not allowed");
          return true;
        }
        const svc = resolveService();
        if (!svc.deleteArchivedMissions) {
          throw new MissionWebError("E_UNAVAILABLE", "mission delete not supported", false);
        }
        await readJsonBody(req, true);
        sendJson(res, 200, await svc.deleteArchivedMissions(actor));
        return true;
      }

      const oneMatch = /^\/mission\/api\/missions\/([^/]+)$/.exec(pathname);
      if (oneMatch && oneMatch[1] !== "cleanup" && oneMatch[1] !== "delete-archived") {
        const missionId = decodeSegment(oneMatch[1]);
        const svc = resolveService();
        if (method === "GET") {
          const found = await svc.getPlan(missionId);
          if (!found) {
            sendError(res, 404, "E_NOT_FOUND", `mission ${missionId} not found`);
            return true;
          }
          sendJson(res, 200, { mission: found.mission });
          return true;
        }
        if (method === "PATCH") {
          if (!svc.updateMission) throw new MissionWebError("E_UNAVAILABLE", "mission edit not supported", false);
          const body = await readJsonBody(req);
          const result = await svc.updateMission(missionId, parseUpdateInput(body), actor);
          sendJson(res, 200, "mission" in result ? result : { mission: result });
          return true;
        }
        if (method === "DELETE") {
          if (!svc.deleteMission) throw new MissionWebError("E_UNAVAILABLE", "mission delete not supported", false);
          sendJson(res, 200, await svc.deleteMission(missionId, actor));
          return true;
        }
        sendError(res, 405, "E_BAD_REQUEST", "method not allowed");
        return true;
      }

      const archiveMatch = /^\/mission\/api\/missions\/([^/]+)\/(archive|unarchive)$/.exec(pathname);
      if (archiveMatch) {
        if (method !== "POST") {
          sendError(res, 405, "E_BAD_REQUEST", "method not allowed");
          return true;
        }
        const missionId = decodeSegment(archiveMatch[1]);
        const action = archiveMatch[2];
        const svc = resolveService();
        if (action === "archive") {
          if (!svc.archiveMission) {
            throw new MissionWebError("E_UNAVAILABLE", "mission archive not supported", false);
          }
          sendJson(res, 200, await svc.archiveMission(missionId, actor));
        } else {
          if (!svc.unarchiveMission) {
            throw new MissionWebError("E_UNAVAILABLE", "mission unarchive not supported", false);
          }
          sendJson(res, 200, await svc.unarchiveMission(missionId, actor));
        }
        return true;
      }

      const planMatch = /^\/mission\/api\/([^/]+)\/plan$/.exec(pathname);
      if (planMatch) {
        const missionId = decodeSegment(planMatch[1]);
        if (method === "GET") {
          const svc = resolveService();
          const found = await svc.getPlan(missionId);
          if (!found) {
            sendError(res, 404, "E_NOT_FOUND", `mission ${missionId} not found`);
            return true;
          }
          sendJson(res, 200, found);
          return true;
        }
        if (method === "PUT") {
          const svc = resolveService();
          const body = await readJsonBody(req);
          const revision = body.revision;
          if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 0) {
            throw new MissionWebError("E_BAD_REQUEST", "revision must be a non-negative integer");
          }
          const steps = parsePlanSteps(body.steps);
          const updated = await svc.editPlan({ mission_id: missionId, revision, steps }, actor);
          sendJson(res, 200, {
            mission_id: missionId,
            revision: updated.revision,
            plan: updated.plan,
          });
          return true;
        }
        sendError(res, 405, "E_BAD_REQUEST", "method not allowed");
        return true;
      }

      // R87: a mission blocked by a cap or an error: Continue (same machine, from its step) or stop. Owner login only.
      const blockMatch = /^\/mission\/api\/([^/]+)\/(continue|stop)$/.exec(pathname);
      if (blockMatch) {
        if (method !== "POST") {
          sendError(res, 405, "E_BAD_REQUEST", "method not allowed");
          return true;
        }
        if (!login) {
          sendError(res, 401, "E_UNAUTHENTICATED", "Sign in as the owner to do this.");
          return true;
        }
        const missionId = decodeSegment(blockMatch[1]);
        const svc = resolveService();
        const act = blockMatch[2] === "continue" ? svc.continueMission : svc.stopMission;
        if (!act) throw new MissionWebError("E_UNAVAILABLE", `mission ${blockMatch[2]} not supported`, false);
        await readJsonBody(req, true);
        sendJson(res, 200, await act.call(svc, missionId, actor));
        return true;
      }

      // R122: set an ended mission up again (the same mission, a new run). Owner login only.
      const rerunMatch = /^\/mission\/api\/([^/]+)\/rerun$/.exec(pathname);
      if (rerunMatch) {
        if (method !== "POST") {
          sendError(res, 405, "E_BAD_REQUEST", "method not allowed");
          return true;
        }
        if (!login) {
          sendError(res, 401, "E_UNAUTHENTICATED", "Sign in as the owner to do this.");
          return true;
        }
        const svc = resolveService();
        if (!svc.rerunMission) throw new MissionWebError("E_UNAVAILABLE", "mission rerun not supported", false);
        await readJsonBody(req, true);
        sendJson(res, 200, await svc.rerunMission(decodeSegment(rerunMatch[1]), actor));
        return true;
      }

      const startMatch = /^\/mission\/api\/([^/]+)\/start$/.exec(pathname);
      if (startMatch) {
        if (method !== "POST") {
          sendError(res, 405, "E_BAD_REQUEST", "method not allowed");
          return true;
        }
        const missionId = decodeSegment(startMatch[1]);
        const svc = resolveService();
        const started = await svc.startMission(missionId, actor);
        sendJson(res, 200, started);
        return true;
      }

      const trustMatch = /^\/mission\/api\/(?:sops|([^/]+)\/(mode|audit|recommendations\/[^/]+\/(?:done|dismiss)))$/.exec(pathname);
      if (trustMatch) {
        const trust = (resolveService() as MissionWebService & { trust?: TrustService }).trust;
        const part = trustMatch[2] ?? "mode"; // /mission/api/sops is answered by handleMode too
        const deps = part === "audit" ? trust?.audit : part.startsWith("recommendations") ? trust?.recommendations : trust?.mode;
        if (!deps) throw new MissionWebError("E_UNAVAILABLE", "trust service not configured", true);
        if (part === "audit") await handleAudit(deps as AuditDeps, req, res);
        else if (part.startsWith("recommendations")) await handleRecommendation(deps as Parameters<typeof handleRecommendation>[0], req, res);
        else await handleMode(deps as ModeApiDeps, req, res);
        return true;
      }

      if (pathname === "/mission/api/version") {
        if (method !== "GET" && method !== "HEAD") {
          sendError(res, 405, "E_BAD_REQUEST", "method not allowed");
          return true;
        }
        const info = typeof options.version === "function" ? await options.version() : await resolveReleaseVersion(options.version);
        sendJson(res, 200, info);
        return true;
      }

      if (pathname === "/mission/api/changes") {
        if (method !== "GET") {
          sendError(res, 405, "E_BAD_REQUEST", "method not allowed");
          return true;
        }
        if (!options.changes) throw new MissionWebError("E_UNAVAILABLE", "changes store not configured", true);
        await handleChanges(options.changes, req, res);
        return true;
      }

      if (pathname.startsWith("/mission/api/")) {
        sendError(res, 404, "E_NOT_FOUND", "not found");
        return true;
      }

      if (method !== "GET" && method !== "HEAD") {
        sendError(res, 405, "E_BAD_REQUEST", "method not allowed");
        return true;
      }

      const staticSub = pathname.startsWith("/mission/static/")
        ? pathname.slice("/mission/static/".length)
        : pathname.slice("/mission/".length);

      if (staticSub.startsWith("theme/")) {
        serveStaticFile(themeDir, staticSub.slice("theme/".length), req, res);
        return true;
      }

      serveStaticFile(staticDir, staticSub, req, res);
      return true;
    } catch (err) {
      if (!res.headersSent) {
        sendServiceError(res, err);
      } else if (!res.destroyed) {
        res.destroy();
      }
      return true;
    }
  }

  return {
    handle,
    setService(service: MissionWebService | null): void {
      currentService = service;
    },
  };
}

/**
 * Mounts /mission/ static and API routes onto an existing http.Server (such as the canvas server).
 * Intercepts /mission* paths before existing request listeners so POST/PUT and static assets are not
 * rejected by the canvas handler.
 */
export function mountMissionRoutes(
  server: http.Server,
  options: MountMissionRoutesOptions = {},
): MountedMissionRoutes {
  const router = createMissionHandler(options);
  const existing = server.listeners("request").slice() as Array<
    (req: http.IncomingMessage, res: http.ServerResponse) => void
  >;
  server.removeAllListeners("request");

  server.on("request", (req, res) => {
    void (async () => {
      const handled = await router.handle(req, res);
      if (handled) return;
      if (existing.length > 0) {
        for (const fn of existing) {
          fn.call(server, req, res);
        }
        return;
      }
      sendError(res, 404, "E_NOT_FOUND", "not found");
    })();
  });

  return {
    setService: router.setService,
  };
}
