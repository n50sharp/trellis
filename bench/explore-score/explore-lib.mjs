// D108b (Kheira v1.0.7): small pure helpers of the runner (arguments, browser lookup, file store, result shape). No browser, no network.
import { existsSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { Duplex } from "node:stream";
import { join, dirname } from "node:path";

/**
 * --url ADDR --minutes N --out DIR [--connect http://HOST:PORT] [--chrome PATH] [--aux DIR] [--test-ms N] [--commit SHA] [--label TEXT]
 * D110a: [--runs N] (1 to 3 exploring passes back to back)
 * D108f: [--agent] [--token-cap N] [--agent-model ID] [--agent-provider ID] [--agent-key-file PATH]
 */
export function parseArgs(argv) {
  const o = { minutes: 15, testMs: 30_000, agent: false, tokenCap: 400_000, runs: 1 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a === "--url" && v) (o.url = v), i++;
    else if (a === "--minutes" && v) (o.minutes = Number(v)), i++;
    else if (a === "--out" && v) (o.out = v), i++;
    else if (a === "--connect" && v) (o.connect = v), i++;
    else if (a === "--chrome" && v) (o.chrome = v), i++;
    else if (a === "--aux" && v) (o.aux = v), i++;
    else if (a === "--test-ms" && v) (o.testMs = Number(v)), i++;
    else if (a === "--commit" && v) (o.commit = v), i++;
    else if (a === "--label" && v) (o.label = v), i++;
    else if (a === "--runs" && v) (o.runs = Number(v)), i++;
    else if (a === "--agent") o.agent = true;
    else if (a === "--token-cap" && v) (o.tokenCap = Number(v)), i++;
    else if (a === "--agent-model" && v) (o.agentModel = v), i++;
    else if (a === "--agent-provider" && v) (o.agentProvider = v), i++;
    else if (a === "--agent-base-url" && v) (o.agentBaseUrl = v), i++;
    else if (a === "--agent-key-file" && v) (o.agentKeyFile = v), i++;
    else throw new Error(`unknown or incomplete argument: ${a}`);
  }
  if (!o.url) throw new Error("--url is required (the address the God's Eye View copy is served on)");
  if (!o.out) throw new Error("--out is required (a folder for the skills and the result)");
  if (o.connect !== undefined && !/^https?:\/\/[^\s/]+:\d+\/?$/.test(o.connect)) throw new Error("--connect must look like http://127.0.0.1:9333 (the debugging address of a running browser)");
  if (!(o.minutes > 0 && o.minutes <= 120)) throw new Error("--minutes must be between 0 and 120");
  if (!(Number.isInteger(o.runs) && o.runs >= 1 && o.runs <= 3)) throw new Error("--runs must be a whole number from 1 to 3 (how many exploring passes run back to back on the same copy)");
  if (!(Number.isInteger(o.tokenCap) && o.tokenCap >= 1000 && o.tokenCap <= 5_000_000)) throw new Error("--token-cap must be a whole number from 1000 to 5000000 (the most model tokens the agent may use in one run)");
  if (o.agentBaseUrl !== undefined && !/^http:\/\/(127\.0\.0\.1|localhost):\d+(\/|$)/.test(o.agentBaseUrl)) throw new Error("--agent-base-url is for testing and must be on this machine (http://127.0.0.1:PORT/...): the model key goes to that address");
  return o;
}

/** where a headless Chrome may be: the given path, CHROME / TRELLIS_TEST_CHROME, Kheira's own install, Playwright's cache, then the usual names */
export function browserCandidates(env = process.env, home = homedir()) {
  const out = [env.CHROME, env.TRELLIS_TEST_CHROME, "/opt/trellis/chrome-headless-shell/chrome-headless-shell"];
  for (const root of [join(home, ".cache/ms-playwright")]) {
    try {
      for (const d of readdirSync(root).sort().reverse()) {
        if (d.startsWith("chromium_headless_shell")) out.push(join(root, d, "chrome-headless-shell-linux64/chrome-headless-shell"));
        else if (d.startsWith("chromium-")) out.push(join(root, d, "chrome-linux/chrome"), join(root, d, "chrome-linux64/chrome"));
      }
    } catch {
      // no cache
    }
  }
  out.push("/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser");
  return out.filter(Boolean);
}

export function findBrowser(given, exists = existsSync, env = process.env, home = homedir()) {
  if (given) return exists(given) ? given : undefined;
  return browserCandidates(env, home).find((p) => exists(p));
}

/** the skills store of the learn service, kept as plain files in a temporary folder (SKILL.md per skill) */
export function fileSkillStore(dir, now = () => new Date().toISOString()) {
  mkdirSync(dir, { recursive: true });
  const skills = new Map();
  const write = (s) => {
    const d = join(dir, s.id);
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "SKILL.md"), s.text);
  };
  return {
    async create(id, text) {
      const s = { id, text, updated_at: now() };
      skills.set(id, s);
      write(s);
    },
    async list() {
      return [...skills.values()].map((s) => ({ ...s }));
    },
    async patch(id, oldText, newText) {
      const s = skills.get(id);
      if (!s) throw new Error(`no skill ${id}`);
      if (!s.text.includes(oldText)) throw new Error(`skill ${id}: the text to replace is not there`);
      s.text = s.text.replace(oldText, newText);
      s.updated_at = now();
      write(s);
    },
    async archive(id) {
      skills.delete(id);
    },
    async writeFile(id, rel, content) {
      const d = join(dir, id, ...rel.split("/").slice(0, -1));
      mkdirSync(d, { recursive: true });
      writeFileSync(join(dir, id, rel), content);
    },
  };
}

/** one saved skill as the scorer reads it */
export function scorerSkill({ info, data }) {
  return {
    id: info.id,
    name: info.name,
    title: info.title,
    app: { name: info.app?.name ?? "", origin: info.app?.origin ?? "" },
    steps: info.steps,
    goal: data?.goal ? { text: data.goal.text, objective: data.goal.objective, check: data.goal.check } : undefined,
    test: data?.test ? { status: data.test.status, reason: data.test.reason } : { status: "untested" },
    read_ops: data?.read_ops ?? [],
    // D108h: how the skill's first way reaches the app: the app's own tool, a kept read, or the screen
    via: skillVia(data),
  };
}

/** D108h: "tool" when the skill's first way is a call of the app's own tool, "read" when it is a kept read operation, else "screen" */
export function skillVia(data) {
  if (data?.tool && Array.isArray(data.tool.steps) && data.tool.steps.length > 0) return "tool";
  if (Array.isArray(data?.read_ops) && data.read_ops.length > 0) return "read";
  return "screen";
}

/**
 * D108h: how many saved SKILLS reach the app through its tools, through reads and through the screen (and which). `kept` are the read
 * operations kept from the data calls seen while exploring: together they are ONE driver skill; `keptReads` counts the operations.
 */
export function viaCounts(skills, kept = []) {
  const out = { tool: 0, read: 0, screen: 0, toolSkills: [], readSkills: [], keptReads: kept.length };
  for (const s of skills) {
    const v = s.via ?? "screen";
    out[v] = (out[v] ?? 0) + 1;
    if (v === "tool") out.toolSkills.push(s.name);
    if (v === "read") out.readSkills.push(s.name);
  }
  if (kept.length > 0) {
    out.read++;
    out.readSkills.push(`driver skill (${kept.length} read operations)`);
  }
  return out;
}

/** D108h: a skill exploring saved through a read (its coverage says so) is not a screen skill */
export function withReads(skills, coverage) {
  const read = new Set(coverage.filter((c) => c.via === "read").map((c) => c.skillName));
  return skills.map((s) => (s.via === "screen" && (read.has(s.name) || read.has(s.goal?.objective)) ? { ...s, via: "read" } : s));
}

/** D108h: stands in for the change check (the bench has none): the driver skill's new version is written under `dir` */
export function keptReadProposer(dir) {
  return async (c) => {
    for (const f of c.files) {
      const parts = `${c.name}/${f.path}`.split("/");
      if (parts.some((x) => x === ".." || x === "")) return { ok: false, message: "a file name I will not write", via: "change_proposal" };
      mkdirSync(join(dir, ...parts.slice(0, -1)), { recursive: true });
      writeFileSync(join(dir, ...parts), f.content);
    }
    return { ok: true, message: "kept in the bench's own folder", via: "change_proposal" };
  };
}

/**
 * D108h: the bench's app tool client, used for exploring AND for the test runs (the live node gives its LearnService the same through
 * setTools). No approve: a bench never approves a change. `log` keeps what was called in each phase; call testing() before the test runs.
 */
export function wireBenchTools(service, makeClient) {
  const log = { explore: [], test: [] };
  let phase = "explore";
  const client = () => {
    const c = makeClient();
    return {
      origin: c.origin,
      call: async (way, step) => {
        const r = await c.call(way, step);
        log[phase].push(`${step.tool}: ${r.ok ? "answered" : r.error}`);
        return r;
      },
    };
  };
  service.setTools({ client: () => client() });
  return { client, log, testing: () => void (phase = "test") };
}

/** the single status line the Ryzen script ends with */
export function exploreScoreLine(r) {
  const v = r.via;
  const more = [
    ...(r.run !== undefined ? [`run=${r.run}`] : []),
    ...(r.tried !== undefined ? [`tried=${r.tried}`] : []),
    ...(r.pressesOnCovered !== undefined ? [`pressesOnCovered=${r.pressesOnCovered}`] : []),
    ...(r.continued ? [`continued=${String(r.continued).replace(/\s+/g, "_")}`] : []),
  ];
  return `EXPLORE_SCORE covers=${r.covers} working=${r.working}${v ? ` via_tool=${v.tool} via_read=${v.read} via_screen=${v.screen} read_ops=${v.keptReads}` : ""}${more.length ? ` ${more.join(" ")}` : ""}`;
}

/** D110a: presses spent on items the plan left alone as already covered (a second run must show 0). */
export function pressesOnCovered(trail) {
  return (trail ?? []).filter((t) => t.skipped === "covered").reduce((n, t) => n + (t.presses ?? 0), 0);
}

/** D110a: wraps a port's `sweep` so the exact `tried` / `untried` of every sweep result are summed (never estimated from a message). */
export function wrapSweep(port) {
  const totals = { tried: 0, untried: 0 };
  if (!port || typeof port.sweep !== "function") return { port, totals };
  const wrapped = Object.create(port);
  wrapped.sweep = async (...a) => {
    const r = await port.sweep(...a);
    if (r && Number.isFinite(r.tried)) totals.tried += r.tried;
    if (r && Number.isFinite(r.untried)) totals.untried += r.untried;
    return r;
  };
  return { port: wrapped, totals };
}

/** D110a: the test status of saved skills by item key of their name (`itemKey` is the product's), for ExplorePlan's `known`. */
export function knownFromSkills(skills, itemKey) {
  const m = new Map();
  for (const s of skills ?? []) m.set(itemKey(s.name), s.status === "working" || s.status === "not_working" ? s.status : "untested");
  return m;
}

/** D110a: an ExploreSkillPort over plain files in `<dir>/<id>/...`; `patch` replaces text once and bumps the patch number of `version:`. */
export function fileExplorePort(dir) {
  const at = (id, rel = "SKILL.md") => join(dir, id, rel);
  return {
    async read(id, file = "SKILL.md") {
      try {
        return readFileSync(at(id, file), "utf8");
      } catch {
        return undefined;
      }
    },
    async create(id, text) {
      mkdirSync(join(dir, id), { recursive: true });
      writeFileSync(at(id), text);
    },
    async patch(id, oldText, newText) {
      const cur = readFileSync(at(id), "utf8");
      const i = cur.indexOf(oldText);
      if (i < 0) throw new Error(`the text to replace was not found in ${id}`);
      const next = cur.slice(0, i) + newText + cur.slice(i + oldText.length);
      writeFileSync(at(id), next.replace(/^(version:\s*)(\d+)\.(\d+)\.(\d+)/m, (_, k, a, b, c) => `${k}${a}.${b}.${Number(c) + 1}`));
    },
    async writeFile(id, rel, content) {
      mkdirSync(dirname(at(id, rel)), { recursive: true });
      writeFileSync(at(id, rel), content);
    },
  };
}

/**
 * D108c: the WebSocket address of an already running browser, from its debugging address (http://host:port).
 * The browser names itself (often 127.0.0.1 or localhost); we keep the host and port we actually reached it at,
 * because from Ryzen's WSL the Windows side is not always reachable under the name the browser gives.
 */
export async function resolveBrowserWs(addr, { timeoutMs = 10_000, fetchImpl = fetch } = {}) {
  const base = new URL(addr);
  let info;
  try {
    const res = await fetchImpl(new URL("/json/version", base), { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`answered ${res.status}`);
    info = await res.json();
  } catch (e) {
    throw new Error(`no browser answers at ${addr} (${e?.cause?.code ?? e?.message ?? e})`);
  }
  if (!info?.webSocketDebuggerUrl) throw new Error(`the browser at ${addr} gave no debugging address`);
  const ws = new URL(info.webSocketDebuggerUrl);
  ws.protocol = base.protocol === "https:" ? "wss:" : "ws:";
  ws.host = base.host;
  return ws.href;
}

/**
 * D108c: a WebSocket to a browser as the same NUL-framed duplex stream the product's CdpClient reads from a pipe,
 * so the product's own CDP code runs unchanged over either. Resolves once the socket is open.
 */
export function wsCdpStream(wsUrl, { WebSocketImpl = globalThis.WebSocket, openTimeoutMs = 10_000 } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocketImpl(wsUrl);
    const timer = setTimeout(() => {
      reject(new Error(`the browser did not open its debugging socket at ${wsUrl}`));
      try { ws.close(); } catch { /* closing */ }
    }, openTimeoutMs);
    const duplex = new Duplex({
      read() {},
      write(chunk, _enc, cb) {
        try {
          ws.send(String(chunk).replace(/\0$/, ""));
          cb();
        } catch (e) {
          cb(e);
        }
      },
      final(cb) {
        try { ws.close(); } catch { /* closing */ }
        cb();
      },
      destroy(err, cb) {
        try { ws.close(); } catch { /* closing */ }
        cb(err);
      },
    });
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolve(duplex);
    });
    ws.addEventListener("message", (ev) => duplex.push(`${typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8")}\0`));
    ws.addEventListener("close", () => duplex.push(null));
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error(`could not open the browser's debugging socket at ${wsUrl}`));
    });
  });
}

/** D108c: try a call again while the page is too busy to answer (a software-drawn 3D page), then give the last real error */
export async function untilAnswers(fn, { tries = 6, waitMs = 5000, onRetry } = {}) {
  let last;
  for (let i = 1; i <= tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (i < tries) {
        onRetry?.(i, e);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
  }
  throw last;
}

// ---- D108e: each test run starts from the app's saved settings as they were BEFORE exploring ---------------------------------------
// The 5 Dec run (15 min) pressed "Deutsch DE": the app saved German, kept it after a reload, and all 24 test runs failed to find an English
// button. The bench now clears the test browser's site storage (what the app saved: local and session storage, cookies) before exploring,
// keeps a copy, and puts the copy back before every test run, so a setting that exploring changed shows as a finding, not as failed tests.
// `cdp` is anything with send(method, params) -> result (a page session). Nothing here names an app.

/** What the app saved in the browser for its own site: local storage, session storage and cookies. */
export async function readSiteStorage(cdp, origin) {
  const r = await cdp.send("Runtime.evaluate", {
    expression: "JSON.stringify({ local: Object.fromEntries(Object.entries(localStorage)), session: Object.fromEntries(Object.entries(sessionStorage)) })",
    returnByValue: true,
  });
  let box = { local: {}, session: {} };
  try {
    box = JSON.parse(r?.result?.value ?? "{}");
  } catch {
    // a page that cannot answer has saved nothing we can read
  }
  const c = await cdp.send("Network.getCookies", { urls: [origin] }).catch(() => undefined);
  return { local: box.local ?? {}, session: box.session ?? {}, cookies: Array.isArray(c?.cookies) ? c.cookies : [] };
}

/** Clears everything the app saved for its site (local and session storage, cookies, databases, caches). */
export async function clearSiteStorage(cdp, origin) {
  await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" }).catch(() => undefined);
  await cdp.send("Network.clearBrowserCookies", {}).catch(() => undefined);
  await cdp.send("Runtime.evaluate", { expression: "localStorage.clear(); sessionStorage.clear(); 0", returnByValue: true }).catch(() => undefined);
}

/** Writes a copy made by readSiteStorage back. */
export async function writeSiteStorage(cdp, copy) {
  const expr = `(() => { const c = ${JSON.stringify({ local: copy.local ?? {}, session: copy.session ?? {} })}; for (const [k, v] of Object.entries(c.local)) localStorage.setItem(k, v); for (const [k, v] of Object.entries(c.session)) sessionStorage.setItem(k, v); return 0; })()`;
  await cdp.send("Runtime.evaluate", { expression: expr, returnByValue: true });
  const cookies = (copy.cookies ?? []).map((k) => ({ name: k.name, value: k.value, domain: k.domain, path: k.path, secure: k.secure, httpOnly: k.httpOnly, ...(k.sameSite ? { sameSite: k.sameSite } : {}), ...(k.expires > 0 ? { expires: k.expires } : {}) }));
  if (cookies.length > 0) await cdp.send("Network.setCookies", { cookies }).catch(() => undefined);
}

/** The app's saved settings as they were: clear, then write the copy. The caller loads the start address again afterwards. */
export async function resetSiteStorage(cdp, origin, copy) {
  await clearSiteStorage(cdp, origin);
  await writeSiteStorage(cdp, copy);
}

/** What changed between two copies, in plain words (names only, never values): "local storage: language". Empty = nothing changed. */
export function storageChanges(before, now) {
  const out = [];
  for (const [area, label] of [["local", "local storage"], ["session", "session storage"]]) {
    const a = before?.[area] ?? {};
    const b = now?.[area] ?? {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (a[k] !== b[k]) out.push(`${label}: ${k}`);
  }
  const ck = (l) => new Map((l ?? []).map((c) => [`${c.name}@${c.domain}`, c.value]));
  const ca = ck(before?.cookies);
  const cb = ck(now?.cookies);
  for (const k of new Set([...ca.keys(), ...cb.keys()])) if (ca.get(k) !== cb.get(k)) out.push(`cookie: ${k.split("@")[0]}`);
  return out;
}
