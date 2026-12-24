// Routes GET /mission/api/flow, POST /mission/api/flow/finish, POST /mission/api/flow/reset, GET and PUT /mission/api/welcome
// plus GET /mission/api/welcome/models?provider=<id>[&refresh=1] and GET /mission/api/welcome/claude/status
// (spec 015, tasks.md 'HTTP shapes'; K54 card 4), and the Claude sign-in as Kheira's own account (v1.3.2 cs1a, harness
// docs/v1.3.2/cs0-claude-signin.md option A2): POST and DELETE /mission/api/welcome/claude/login, POST .../claude/login/code.
import { execFile } from "node:child_process";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import type { Welcome } from "./welcome.ts";
import type { IsolationController } from "./isolation.ts";
import { finishBlocker, type FlowState } from "./flow.ts";
import { createClaudeLoginRunner, type ClaudeLoginRunner } from "./claude_login.ts";
import { fail, readJsonObject, sendError, sendJson } from "../http.ts";

export interface ClaudeCliStatus {
  state: "not_installed" | "not_signed_in" | "ready";
  installed: boolean;
  signed_in: boolean;
  version: string;
  plan: string;
  line: string;
  hint: string;
}

export interface ClaudeCliStatusOptions {
  command?: string;
  env?: NodeJS.ProcessEnv;
  includeSystemPrefixes?: boolean;
  timeoutMs?: number;
  /** Kheira's own copies of Claude Code; null = none on this kind of install. Default: ownClaude(). */
  own?: OwnClaude | null;
}

/** Where Kheira keeps its own copies of Claude Code, and the PATH claude gets with them. */
export interface OwnClaude {
  dir: string;
  path: string;
}

const HOME_PREFIXES = [".local/bin", ".claude/local", "bin", ".npm-global/bin", ".bun/bin", ".volta/bin"];
const SYSTEM_PREFIXES = ["/opt/homebrew/bin", "/usr/local/bin"];
const METERED_METHODS = new Set(["api_key", "api_key_helper", "third_party"]);
/** cs0 Verdict wording: aux and trellisd run as their own account, whose Claude login is not the owner's. */
const NOT_SIGNED_IN_HINT =
  "Claude is not signed in for Kheira yet. Kheira runs as its own Windows account, so your own Claude sign-in on this PC does not count.";

function isExecutable(file: string): boolean {
  try {
    fs.accessSync(file, process.platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function searchPathDirs(dirs: string[], name: string): string | null {
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of dirs) {
    if (!dir) continue;
    for (const ext of exts) {
      const cand = path.join(dir, name.endsWith(ext) ? name : `${name}${ext}`);
      if (isExecutable(cand)) return cand;
    }
  }
  return null;
}

/**
 * On Windows, when Kheira runs as the system account, claude is started only from Kheira's own folder, which the core fills
 * (v1.5.0 ax2). The folder, the file names and the PATH are the rule of core/internal/claudebridge/own.go: change both
 * together. The system account is known by its profile folder, which Windows names the same in every language.
 */
export function ownClaude(
  platform: string = process.platform,
  profileDir: string = accountProfileDir(),
  env: NodeJS.ProcessEnv = process.env,
): OwnClaude | null {
  if (platform !== "win32" || !/\\config\\systemprofile\\?$/i.test(profileDir)) return null;
  const root = env.SystemRoot || "C:\\Windows";
  return {
    dir: `${env.ProgramFiles || "C:\\Program Files"}\\Trellis\\claude`,
    path: [
      `${root}\\System32`,
      root,
      `${root}\\System32\\Wbem`,
      `${root}\\System32\\WindowsPowerShell\\v1.0`,
      `${root}\\System32\\OpenSSH`,
    ].join(";"),
  };
}

/** The profile folder of the account this process runs as (not an environment variable). */
function accountProfileDir(): string {
  try {
    return os.userInfo().homedir;
  } catch {
    return "";
  }
}

/** The newest claude-<version>.exe in Kheira's own folder. */
function newestOwnClaude(dir: string): string | null {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return null; // the core has not made a copy yet
  }
  const copies = names.flatMap((name) => {
    const m = /^claude-(\d{1,9})\.(\d{1,9})\.(\d{1,9})\.exe$/.exec(name);
    return m ? [{ name, v: [Number(m[1]), Number(m[2]), Number(m[3])] as const }] : [];
  });
  copies.sort((a, b) => b.v[0] - a.v[0] || b.v[1] - a.v[1] || b.v[2] - a.v[2]);
  return copies[0] ? path.join(dir, copies[0].name) : null;
}

/** The claude Kheira runs and its env: the status check and the sign-in runner (claude_login.ts) share them. */
export function resolveClaude(opts: ClaudeCliStatusOptions): { bin: string | null; env: NodeJS.ProcessEnv } {
  const own = opts.own === undefined ? ownClaude() : opts.own;
  const env = scrubbedClaudeEnv(opts.env ?? process.env);
  if (!own) return { bin: installedClaude(opts), env };
  for (const k of Object.keys(env)) if (k.toUpperCase() === "PATH") delete env[k];
  env.PATH = own.path;
  return { bin: newestOwnClaude(own.dir), env };
}

/** What to tell the owner when there is no claude to run. */
export function claudeMissing(opts: ClaudeCliStatusOptions): { line: string; hint: string } {
  const own = opts.own === undefined ? ownClaude() : opts.own;
  if (own && installedClaude(opts)) {
    return {
      line: "Claude Code is installed, but Kheira has not made its own copy of it yet.",
      hint: "Kheira makes the copy by itself within a few minutes, after checking that Claude Code is signed by Anthropic, PBC. If this message stays, install the newest Claude Code.",
    };
  }
  return {
    line: "Claude Code is not installed on this machine.",
    hint: "Install it with: npm install -g @anthropic-ai/claude-code, then run: claude auth login",
  };
}

/** The Claude Code installed on this machine: on PATH, else in the usual folders. */
function installedClaude(opts: ClaudeCliStatusOptions): string | null {
  const env = opts.env ?? process.env;
  const cmd = opts.command?.trim() || "claude";
  if (path.isAbsolute(cmd) || cmd.includes(path.sep) || cmd.includes("/")) {
    return isExecutable(cmd) ? cmd : null;
  }
  const pathDirs = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const fromPath = searchPathDirs(pathDirs, cmd);
  if (fromPath) return fromPath;
  if (cmd !== "claude") return null;

  const home = process.platform === "win32" ? env.USERPROFILE : env.HOME;
  const prefixes: string[] = [];
  if (home && path.isAbsolute(home)) {
    for (const rel of HOME_PREFIXES) prefixes.push(path.join(home, rel));
  }
  if (process.platform !== "win32" && opts.includeSystemPrefixes !== false) {
    prefixes.push(...SYSTEM_PREFIXES);
  }
  return searchPathDirs(prefixes, cmd);
}

/**
 * The env every Kheira-run claude gets (status check and sign-in): no inherited ANTHROPIC_* / CLAUDE_CODE_*, and no HOME,
 * USERPROFILE or CLAUDE_CONFIG_DIR of its own, so the login lands in the account's own .claude (cs0 Evidence 1-10).
 */
function scrubbedClaudeEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    const up = k.toUpperCase();
    if (up.startsWith("ANTHROPIC_") || up.startsWith("CLAUDE_CODE_")) continue;
    out[k] = v;
  }
  try {
    const user = os.userInfo().username;
    if (user) {
      if (process.platform === "win32") {
        if (!out.USERNAME) out.USERNAME = user;
      } else {
        if (!out.USER) out.USER = user;
        if (!out.LOGNAME) out.LOGNAME = user;
      }
    }
  } catch {
    /* ignore */
  }
  out.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  out.DISABLE_TELEMETRY = "1";
  out.DISABLE_ERROR_REPORTING = "1";
  out.DISABLE_AUTOUPDATER = "1";
  return out;
}

/** How to start claude: a .cmd / .bat claude on Windows runs under cmd.exe. */
export function claudeInvocation(bin: string, args: string[], env: NodeJS.ProcessEnv): { file: string; argv: string[] } {
  const isWinCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
  return isWinCmd ? { file: env.ComSpec || "cmd.exe", argv: ["/d", "/s", "/c", bin, ...args] } : { file: bin, argv: args };
}

function runClaudeCmd(bin: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<{ stdout: string; ok: boolean }> {
  return new Promise((resolve) => {
    const { file, argv } = claudeInvocation(bin, args, env);
    execFile(file, argv, { env, timeout: timeoutMs, windowsHide: true, maxBuffer: 256 * 1024 }, (err, stdout) => {
      resolve({ stdout: String(stdout ?? ""), ok: !err });
    });
  });
}

function formatPlanLabel(raw: unknown): string {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return "";
  if (s.toLowerCase().startsWith("claude")) return s;
  return "Claude " + s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Inspect local Claude Code CLI install and login state using `claude --version` and `claude auth status`.
 * Performs no login and stores no credential (K54 card 4; plugin README L15-24, L232-238).
 */
export async function checkClaudeCliStatus(opts: ClaudeCliStatusOptions = {}): Promise<ClaudeCliStatus> {
  const { bin, env } = resolveClaude(opts);
  if (!bin) {
    return {
      state: "not_installed",
      installed: false,
      signed_in: false,
      version: "",
      plan: "",
      ...claudeMissing(opts),
    };
  }
  const timeoutMs = opts.timeoutMs ?? 8000;
  const [verRes, authRes] = await Promise.all([
    runClaudeCmd(bin, ["--version"], env, timeoutMs),
    runClaudeCmd(bin, ["auth", "status"], env, timeoutMs),
  ]);
  const verMatch = /(\d+\.\d+\.\d+)/.exec(verRes.stdout);
  const version = verMatch ? verMatch[1]! : verRes.stdout.trim().split(/\r?\n/)[0]?.trim() ?? "";

  let auth: Record<string, unknown> | null = null;
  const trimmed = authRes.stdout.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) auth = parsed as Record<string, unknown>;
    } catch {
      auth = null;
    }
  }
  const loggedIn = auth?.loggedIn === true;
  const authMethod = typeof auth?.authMethod === "string" ? auth.authMethod : "";
  const apiProvider = typeof auth?.apiProvider === "string" && auth.apiProvider ? auth.apiProvider : "firstParty";
  const metered = loggedIn && (METERED_METHODS.has(authMethod) || apiProvider !== "firstParty");

  if (metered) {
    return {
      state: "not_signed_in",
      installed: true,
      signed_in: false,
      version,
      plan: "",
      line: "Claude Code is using an API key or cloud backend instead of a Claude subscription.",
      hint: NOT_SIGNED_IN_HINT,
    };
  }
  if (!loggedIn) {
    return {
      state: "not_signed_in",
      installed: true,
      signed_in: false,
      version,
      plan: "",
      line: version ? `Claude Code ${version} is installed, but not signed in.` : "Claude Code is installed, but not signed in.",
      hint: NOT_SIGNED_IN_HINT,
    };
  }
  const plan = formatPlanLabel(auth?.subscriptionType);
  const details = [plan, version ? `Claude Code ${version}` : ""].filter(Boolean).join(", ");
  return {
    state: "ready",
    installed: true,
    signed_in: true,
    version,
    plan,
    line: details ? `Ready (${details})` : "Ready",
    hint: `Signed in to Claude${plan ? ` (${plan})` : ""}. Chat, missions and the planner use this sign-in. Kheira does not keep your password or token; Claude Code keeps the sign-in on this PC.`,
  };
}

export interface WelcomeApiDeps {
  welcome: Welcome;
  flow: { get(login: string): Promise<FlowState> };
  owner: (req: http.IncomingMessage) => string | null;
  /** The live model list of a provider (aux-node models_catalog.ts); absent -> the route answers 404. */
  models?: { list(provider: string, opts?: { refresh?: boolean }): Promise<unknown> };
  /** node isolation status & switch persistence. */
  isolation?: IsolationController;
  /** Local Claude Code CLI status probe (defaults to checkClaudeCliStatus). */
  claudeStatus?: () => Promise<ClaudeCliStatus>;
  /** The Claude sign-in runner (defaults to one runner per process: one sign-in at a time). */
  claudeLogin?: ClaudeLoginRunner;
}

let processLogin: ClaudeLoginRunner | undefined;

/** Accepts (req, res, deps) or (deps, req, res). Returns true when it handled the request. */
export async function handleWelcome(...args: unknown[]): Promise<boolean> {
  const deps = args.find((a) => a && typeof a === "object" && "welcome" in (a as object)) as WelcomeApiDeps;
  const [req, res] = args.filter((a) => a !== deps) as [http.IncomingMessage, http.ServerResponse];
  const url = new URL(req.url ?? "/", "http://x");
  const p = url.pathname;
  const m = req.method ?? "GET";
  if (
    p !== "/mission/api/welcome" &&
    p !== "/mission/api/welcome/isolation" &&
    p !== "/mission/api/welcome/models" &&
    p !== "/mission/api/welcome/claude/status" &&
    p !== "/mission/api/welcome/claude/login" &&
    p !== "/mission/api/welcome/claude/login/code" &&
    p !== "/mission/api/flow" &&
    p !== "/mission/api/flow/finish" &&
    p !== "/mission/api/flow/reset"
  ) {
    return false;
  }
  try {
    if (p === "/mission/api/welcome/claude/status" && m === "GET") {
      sendJson(res, 200, await (deps.claudeStatus ? deps.claudeStatus() : checkClaudeCliStatus()));
      return true;
    }
    const login = deps.owner(req);
    if (p === "/mission/api/welcome/claude/login" || p === "/mission/api/welcome/claude/login/code") {
      const cancel = p === "/mission/api/welcome/claude/login" && m === "DELETE";
      if (m !== "POST" && !cancel) return sendError(res, fail("E_BAD_REQUEST", "method not allowed", 405)), true;
      if (!login) return sendError(res, fail("E_UNAUTHENTICATED", "no owner login", 401)), true;
      const runner = deps.claudeLogin ?? (processLogin ??= createClaudeLoginRunner());
      if (cancel) {
        sendJson(res, 200, { state: (await runner.cancel()) ? "cancelled" : "idle" });
        return true;
      }
      if (p === "/mission/api/welcome/claude/login") {
        sendJson(res, 200, await runner.start());
        return true;
      }
      const body = (await readJsonObject(req)) ?? {};
      const code = typeof body.code === "string" ? body.code.trim() : "";
      // one line only: anything after a line break would reach claude as a second answer
      if (!code || /[\r\n]/.test(code)) return sendError(res, fail("E_BAD_REQUEST", "Paste the code Claude showed you.", 400)), true;
      sendJson(res, 200, await runner.submit(code));
      return true;
    }
    if (p === "/mission/api/welcome/models" && m === "GET") {
      if (!deps.models) return sendError(res, fail("E_NOT_FOUND", "no model list on this node", 404)), true;
      const refresh = url.searchParams.get("refresh") === "1";
      // a refresh makes the node call the provider with the owner's key: owner only
      if (refresh && !login) return sendError(res, fail("E_UNAUTHENTICATED", "no owner login", 401)), true;
      const provider = url.searchParams.get("provider") ?? "";
      const catalog = await deps.models.list(provider, { refresh });
      if (deps.welcome.reconcileLiveModels && catalog && typeof catalog === "object") {
        try {
          await deps.welcome.reconcileLiveModels(
            provider,
            catalog as { source?: string; models?: Array<{ id: string; label?: string; context_window?: number; max_output?: number }> },
          );
        } catch {
          /* reconciliation is best effort; serving the list stays primary */
        }
      }
      sendJson(res, 200, catalog);
      return true;
    }
    if (p === "/mission/api/flow" && m === "GET") {
      sendJson(res, 200, await deps.flow.get(login ?? ""));
      return true;
    }
    if ((p === "/mission/api/flow/finish" || p === "/mission/api/flow/reset") && m === "POST") {
      if (!login) return sendError(res, fail("E_UNAUTHENTICATED", "no owner login", 401)), true;
      const body = await readJsonObject(req);
      if (p === "/mission/api/flow/reset") {
        if (body.confirm !== "reset") return sendError(res, fail("E_BAD_REQUEST", 'send {"confirm":"reset"} to start again', 400)), true;
        await deps.welcome.reset();
        sendJson(res, 200, await deps.flow.get(login));
        return true;
      }
      const before = await deps.flow.get(login);
      if (!before.setup_complete) {
        const why = finishBlocker(before);
        if (why) return sendError(res, fail("E_CONFLICT", why, 409)), true;
        await deps.welcome.complete();
      }
      sendJson(res, 200, await deps.flow.get(login));
      return true;
    }
    if (p === "/mission/api/welcome" && m === "GET") {
      const w = await deps.welcome.get();
      const isolation = deps.isolation ? await deps.isolation.get().catch(() => undefined) : undefined;
      sendJson(res, 200, isolation ? { ...w, isolation } : w);
      return true;
    }
    if (p === "/mission/api/welcome/isolation" && m === "PUT") {
      if (!login) return sendError(res, fail("E_UNAUTHENTICATED", "no owner login", 401)), true;
      if (!deps.isolation) return sendError(res, fail("E_NOT_FOUND", "isolation setting is not available on this node", 404)), true;
      const body = await readJsonObject(req);
      sendJson(res, 200, await deps.isolation.set(String(body.mode ?? ""), `human:${login}`));
      return true;
    }
    if (p === "/mission/api/welcome" && m === "PUT") {
      if (!login) return sendError(res, fail("E_UNAUTHENTICATED", "no owner login", 401)), true;
      const body = await readJsonObject(req);
      const out = await deps.welcome.save({
        name: String(body.name ?? ""),
        provider: String(body.provider ?? ""),
        model: String(body.model ?? ""),
        ...(body.reasoning_effort !== undefined ? { reasoning_effort: String(body.reasoning_effort) } : {}),
        by: `human:${login}`,
      });
      sendJson(res, 200, out);
      return true;
    }
    return false;
  } catch (err) {
    sendError(res, err);
    return true;
  }
}
