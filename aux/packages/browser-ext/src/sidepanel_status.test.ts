// K22: the add-on side panel has one live status line (#chat-status) under its chat, in the words of the pages' own
// formatAssistStatus (mission/static/assist-status.mjs), fed by the poll and ticking every second from the clock.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";
import { fileURLToPath } from "node:url";

import { formatAssistStatus } from "../../mission/static/assist-status.mjs";

const T0 = Date.parse("2026-12-15T10:00:00.000Z");
mock.timers.enable({ apis: ["setInterval", "Date"], now: T0 });

function stubEl(tag = "div"): any {
  let text = "";
  const el: any = {
    tag,
    className: "",
    hidden: false,
    value: "",
    children: [] as any[],
    listeners: {} as Record<string, (ev?: unknown) => unknown>,
    get textContent() {
      return text;
    },
    set textContent(v: string) {
      text = v;
      el.children.length = 0;
    },
    classList: { add: (c: string) => void (el.className += ` ${c}`) },
    setAttribute: () => {},
    addEventListener: (type: string, fn: (ev?: unknown) => unknown) => void (el.listeners[type] = fn),
    append: (...nodes: any[]) => void el.children.push(...nodes),
    closest: () => null,
  };
  return el;
}

const byId = new Map<string, any>();
const $ = (id: string) => byId.get(id) ?? byId.set(id, stubEl()).get(id);
const stored = new Map<string, string>();
const define = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
define("localStorage", {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, v),
  removeItem: (k: string) => void stored.delete(k),
});
define("document", { title: "", getElementById: $, querySelector: () => null, createElement: stubEl });
let fromBackground: (msg: unknown) => void = () => {};
define("chrome", {
  runtime: { sendMessage: async () => ({ ok: false }), onMessage: { addListener: (fn: typeof fromBackground) => void (fromBackground = fn) } },
  tabs: { query: async () => [] },
  permissions: { contains: async () => false, request: async () => false },
});

const { applyPoll } = await import("./sidepanel.ts");

const line = () => $("chat-status");
const thinking = () => $("chat-log").children.filter((c: any) => c.className === "assist-thinking");
const at = () => new Date().toISOString();
/** Ends the turn the last case left, so the next one starts idle. */
const idle = () => applyPoll({ messages: [], working: false });
const click = (i: number) => [
  { at: at(), kind: "action" as const, text: `click Send` },
  { at: at(), kind: "result" as const, text: `refused ${i}`, ok: false },
];
const refused = () => [...click(0), ...click(0), ...click(0)];

test("sidepanel_status: the add-on side panel shows what the agent waits on, for how long, and a repeated failure with its count", () => {
  idle();
  applyPoll({ messages: [], working: true });
  mock.timers.tick(100_000);
  assert.equal(line().textContent, "Waiting for the model's reply, 1 min 40 s");
  assert.equal(line().hidden, false);

  applyPoll({ messages: [], working: true, steps: refused() });
  assert.equal(line().textContent, "Tried click Send 3 times, refused each time");
});

test("sidepanel_status: with no steps the clock alone moves the wait on, with no new poll", () => {
  idle();
  applyPoll({ messages: [], working: true });
  mock.timers.tick(7_000);
  assert.equal(line().textContent, "Waiting for the model's reply, 7 s");
  mock.timers.tick(93_000);
  assert.equal(line().textContent, "Waiting for the model's reply, 1 min 40 s");
});

test("sidepanel_status: an action without a result shows as running, with its time", () => {
  idle();
  applyPoll({ messages: [], working: true, steps: [{ at: at(), kind: "action", text: "open the Inbox page" }] });
  mock.timers.tick(5_000);
  assert.equal(line().textContent, "Running: open the Inbox page, 5 s");
});

test("sidepanel_status: three identical refused results show the retry line with the count", () => {
  idle();
  applyPoll({ messages: [], working: true, steps: refused() });
  assert.equal(line().textContent, "Tried click Send 3 times, refused each time");
});

test("sidepanel_status: a pending approval shows as waiting for the owner, and idle leaves the line empty and hidden", () => {
  idle();
  const ask = (state: "pending" | "approved") => ({
    msg_id: "apr-run:1",
    role: "agent" as const,
    text: "I need your approval to do this: click Send.",
    at: new Date(T0).toISOString(),
    approval: { request_id: "run:1", state, summary: "click Send", deadline: Date.now() + 600_000 },
  });
  applyPoll({ messages: [ask("pending")], working: false });
  assert.equal(line().textContent, "Waiting for your approval");
  assert.equal(line().hidden, false);

  applyPoll({ messages: [ask("approved")], working: false });
  assert.equal(line().textContent, "");
  assert.equal(line().hidden, true);
  mock.timers.tick(5_000);
  assert.equal(line().textContent, "", "an ended turn does not tick on");
});

test("sidepanel_status: the next turn counts from its own start", () => {
  idle();
  applyPoll({ messages: [], working: true });
  mock.timers.tick(30_000);
  idle();
  assert.equal(line().hidden, true);
  mock.timers.tick(30_000);
  applyPoll({ messages: [], working: true });
  mock.timers.tick(2_000);
  assert.equal(line().textContent, "Waiting for the model's reply, 2 s");
});

test("sidepanel_status: the Thinking line still shows in the chat while the status line is up", () => {
  idle();
  applyPoll({ messages: [], working: true });
  assert.equal(thinking().length, 1);
  assert.equal(line().textContent, "Waiting for the model's reply, 0 s");
});

test("sidepanel_status: the line still shows and updates with steps off", () => {
  idle();
  $("verbose-btn").listeners.click();
  try {
    assert.equal($("verbose-btn").textContent, "Steps: off");
    applyPoll({ messages: [], working: true, steps: [{ at: at(), kind: "action", text: "read the page" }] });
    mock.timers.tick(3_000);
    assert.equal(line().textContent, "Running: read the page, 3 s");
    assert.equal(line().hidden, false);
  } finally {
    $("verbose-btn").listeners.click();
  }
});

// Mounting assist-panel.mjs needs its test's whole fake page, so this compares with the one function that panel calls.
test("sidepanel_status: the side panel and the pages' assist panel give the same text for the same input", () => {
  for (const steps of [[], [{ at: at(), kind: "action" as const, text: "read the page" }], refused()]) {
    idle();
    const startedAt = Date.now();
    applyPoll({ messages: [], working: true, steps });
    mock.timers.tick(65_000);
    assert.equal(line().textContent, formatAssistStatus({ steps, working: true, approvals: 0, now: Date.now(), startedAt }));
  }
});

test("sidepanel_status: the add-on build ships assist-status.mjs and the line sits right under the chat", () => {
  const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ext-k22-"));
  try {
    const pkg = path.join(tmp, "browser-ext");
    for (const d of ["scripts", "src", "static"]) fs.cpSync(path.join(pkgRoot, d), path.join(pkg, d), { recursive: true });
    fs.copyFileSync(path.join(pkgRoot, "package.json"), path.join(pkg, "package.json"));
    fs.mkdirSync(path.join(tmp, "mission/static"), { recursive: true });
    for (const f of ["chat-cards.mjs", "page-kit.mjs", "assist-status.mjs"]) fs.copyFileSync(path.resolve(pkgRoot, "../mission/static", f), path.join(tmp, "mission/static", f));
    execFileSync(process.execPath, [path.join(pkg, "scripts/build.mjs")], { cwd: pkg, stdio: "pipe" });
    const dist = path.join(pkg, "dist/trellis-browser-ext");
    assert.ok(fs.existsSync(path.join(dist, "assist-status.mjs")), "assist-status.mjs is in the add-on");
    assert.match(fs.readFileSync(path.join(dist, "sidepanel.js"), "utf8"), /from "\.\/assist-status\.mjs"/);
    const html = fs.readFileSync(path.join(dist, "sidepanel.html"), "utf8");
    const tag = html.match(/id="chat-log"[^>]*>\s*<\/div>\s*(<div[^>]*id="chat-status"[^>]*>)/)?.[1] ?? "";
    assert.match(tag, /class="assist-status"/, "#chat-status follows #chat-log");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// Last: it leaves the panel connected.
test("sidepanel_status: the owner's own send drives the line until the answer lands", async () => {
  idle();
  let answer: (res: Response) => void = () => {};
  // only the assist POST is ever answered: every read stays open, so no poll can feed the line
  define("fetch", (url: string, init?: RequestInit) =>
    new Promise<Response>((resolve) => {
      if (init?.method === "POST" && String(url).endsWith("/mission/api/assist")) answer = resolve;
    }),
  );
  const flush = () => new Promise((r) => setImmediate(r));
  fromBackground({ type: "state_update", status: "connected", nodeOrigin: "http://127.0.0.1:1", sessionToken: "tok-1", nodeId: "n1", expiresAt: "", attachedTabs: [] });
  $("chat-input").value = "read my inbox";
  const sent = $("chat-form").listeners.submit({ preventDefault: () => {} });
  await flush();
  mock.timers.tick(100_000);
  assert.equal(line().textContent, "Waiting for the model's reply, 1 min 40 s");
  assert.equal(line().hidden, false);
  assert.equal(thinking().length, 1);

  answer(new Response(JSON.stringify({ msg_id: "am_1", say: "Two new messages." })));
  await sent;
  assert.equal(line().textContent, "");
  assert.equal(line().hidden, true);
});
