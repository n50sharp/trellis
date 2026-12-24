// v1.3.2 cs1a: Kheira drives Claude Code's own sign-in as Kheira's own account (harness docs/v1.3.2/cs0-claude-signin.md,
// option A2 and '## Cards' runner rules). aux runs as the same account as trellisd (cs0 Evidence 1-10), so the login that
// `claude auth login` writes here is the one every agent's claude reads. Kheira keeps nothing: Claude Code keeps the login.
//
// Runner rules: `claude auth login --claudeai` always; the command and env of the status check (api.ts); plain pipes, no
// terminal; one login at a time; the first https://claude.ai/ link anywhere in stdout; the pasted code goes to stdin, then
// stdin closes; killed after 10 minutes and on cancel; logs only start, url-shown, done(rc), timeout (never stdin or the code).
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { fail } from "../http.ts";
import {
  checkClaudeCliStatus,
  claudeInvocation,
  resolveClaudeCommand,
  scrubbedClaudeEnv,
  type ClaudeCliStatus,
  type ClaudeCliStatusOptions,
} from "./api.ts";

export interface ClaudeLoginOptions extends Pick<ClaudeCliStatusOptions, "command" | "env" | "includeSystemPrefixes"> {
  /** Kill the sign-in after this long (default 10 minutes). */
  timeoutMs?: number;
  /** How long start() waits for claude to print the link (default 30 s). */
  linkWaitMs?: number;
  /** One line per event: start, url-shown, done(rc=..), timeout. Default: stderr. */
  log?: (line: string) => void;
  /** The status check after claude exits (default: checkClaudeCliStatus with the same command and env). */
  status?: () => Promise<ClaudeCliStatus>;
}

export interface ClaudeLoginResult {
  state: "signed_in" | "failed";
  line: string;
  status: ClaudeCliStatus;
}

export interface ClaudeLoginRunner {
  running(): boolean;
  /** Starts `claude auth login --claudeai` and answers the sign-in link. 409 while one runs. */
  start(): Promise<{ state: "waiting_code"; url: string }>;
  /** Writes the pasted code to the waiting claude, waits for it to exit, then reruns `claude auth status`. */
  submit(code: string): Promise<ClaudeLoginResult>;
  /** Kills a running sign-in. False when none runs. */
  cancel(): Promise<boolean>;
}

export const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
export const LINE_BAD_CODE = "That code did not work. Codes work once and only for a few minutes. Start again.";
export const LINE_TIMED_OUT = "The sign-in timed out. Start again.";

// ESC [ ... (colours) and ESC ] ... BEL / ESC \ (terminal hyperlinks): stripped so a coloured link still matches
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
// a link counts once whitespace follows it, so a link split over two stdout chunks is never cut short
const LINK = /https:\/\/claude\.ai\/[^\s"'<>]+(?=\s)/;

/** The first https://claude.ai/ link anywhere in claude's output, or null (never matches a whole line: the words change). */
export function findClaudeLink(out: string): string | null {
  return LINK.exec(out.replace(ANSI, ""))?.[0] ?? null;
}

interface Active {
  child: ChildProcess;
  exited: Promise<number | null>;
  timer: NodeJS.Timeout;
  submitted: boolean;
}

function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  if (process.platform === "win32") {
    // a .cmd claude runs under cmd.exe: kill the whole tree, not only the shell
    execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {});
  } else {
    child.kill("SIGTERM");
  }
}

export function createClaudeLoginRunner(opts: ClaudeLoginOptions = {}): ClaudeLoginRunner {
  const log = opts.log ?? ((line: string) => process.stderr.write(`[welcome] ${line}\n`));
  const status =
    opts.status ??
    (() =>
      checkClaudeCliStatus({
        ...(opts.command !== undefined ? { command: opts.command } : {}),
        ...(opts.env !== undefined ? { env: opts.env } : {}),
        ...(opts.includeSystemPrefixes !== undefined ? { includeSystemPrefixes: opts.includeSystemPrefixes } : {}),
      }));
  let active: Active | null = null;
  let timedOut = false;

  async function start(): Promise<{ state: "waiting_code"; url: string }> {
    if (active) throw fail("E_CONFLICT", "A Claude sign-in is already running. Finish it or cancel it first.", 409);
    const bin = resolveClaudeCommand(opts);
    if (!bin) throw fail("E_NOT_FOUND", "Claude Code is not installed on this machine.", 404);
    const env = scrubbedClaudeEnv(opts.env ?? process.env);
    const { file, argv } = claudeInvocation(bin, ["auth", "login", "--claudeai"], env);
    const child = spawn(file, argv, { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    timedOut = false;
    const exited = new Promise<number | null>((resolve) => {
      child.once("error", () => resolve(null));
      child.once("close", (rc) => resolve(rc));
    });
    const timer = setTimeout(() => {
      log("claude sign-in: timeout");
      timedOut = true;
      killTree(child);
    }, opts.timeoutMs ?? LOGIN_TIMEOUT_MS);
    const me: Active = { child, exited, timer, submitted: false };
    active = me;
    log("claude sign-in: start");
    void exited.then((rc) => {
      clearTimeout(timer);
      log(`claude sign-in: done(rc=${rc ?? "killed"})`);
      if (active === me) active = null;
    });
    child.stdin?.on("error", () => {}); // claude may exit before it reads the code
    child.stderr?.resume();

    let out = "";
    const url = await new Promise<string | null>((resolve) => {
      const wait = setTimeout(() => resolve(null), opts.linkWaitMs ?? 30_000);
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        if (out.length < 64 * 1024) out += chunk;
        const link = findClaudeLink(out);
        if (link) {
          clearTimeout(wait);
          resolve(link);
        }
      });
      void exited.then(() => {
        clearTimeout(wait);
        resolve(findClaudeLink(out + "\n"));
      });
    });
    if (!url || active !== me) {
      killTree(child);
      await exited;
      if (timedOut) throw fail("E_CONFLICT", LINE_TIMED_OUT, 409);
      throw fail("E_PROVIDER", "Claude Code did not show a sign-in link. Check that Claude Code is up to date, then start again.", 502);
    }
    log("claude sign-in: url-shown");
    return { state: "waiting_code", url };
  }

  async function submit(code: string): Promise<ClaudeLoginResult> {
    const me = active;
    if (!me || me.submitted) {
      throw fail("E_CONFLICT", timedOut ? LINE_TIMED_OUT : "No Claude sign-in is waiting for a code. Press Sign in to Claude first.", 409);
    }
    me.submitted = true;
    me.child.stdin?.end(`${code.trim()}\n`);
    await me.exited;
    const now = await status();
    if (timedOut) return { state: "failed", line: LINE_TIMED_OUT, status: now };
    if (now.state === "ready") return { state: "signed_in", line: now.line, status: now };
    return { state: "failed", line: LINE_BAD_CODE, status: now };
  }

  async function cancel(): Promise<boolean> {
    const me = active;
    if (!me) return false;
    killTree(me.child);
    await me.exited;
    return true;
  }

  return { running: () => active !== null, start, submit, cancel };
}
