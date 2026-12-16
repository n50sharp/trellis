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
    dataset: {} as Record<string, string>,
    children: [] as any[],
    listeners: {} as Record<string, (ev?: unknown) => unknown>,
    get textContent() {
      return text;
    },
    set textContent(v: string) {
      text = v;
      el.children.length = 0;
    },
    classList: {
      add: (c: string) => void (el.className += ` ${c}`),
      contains: (c: string) => el.className.split(/\s+/).includes(c),
    },
    get ownerDocument() {
      return (globalThis as any).document;
    },
    replaceChildren: (...nodes: any[]) => {
      text = "";
      el.children.splice(0, el.children.length, ...nodes);
    },
    setAttribute: () => {},
    addEventListener: (type: string, fn: (ev?: unknown) => unknown) => void (el.listeners[type] = fn),
    append: (...nodes: any[]) => void el.children.push(...nodes),
    after: () => {},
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
    for (const f of ["chat-cards.mjs", "page-kit.mjs", "assist-status.mjs", "chat-render.mjs", "chat-render-purify.mjs"]) fs.copyFileSync(path.resolve(pkgRoot, "../mission/static", f), path.join(tmp, "mission/static", f));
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
      // the reply-so-far read is answered with nothing: left open it would stay in flight for the streaming test below
      else if (String(url).includes("/mission/api/assist/partial")) resolve(new Response(JSON.stringify({ active: false, seq: 0 })));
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

// The shared markdown renderer, step cards and reply streaming. These run after the test above and use its connected panel.

/** Every descendant of a stub element with this class, in document order. */
function withClass(root: any, cls: string): any[] {
  return root.children.flatMap((c: any) => [
    ...(typeof c === "object" && String(c.className ?? "").split(/\s+/).includes(cls) ? [c] : []),
    ...(typeof c === "object" && c.children ? withClass(c, cls) : []),
  ]);
}
const deepText = (n: any): string => (typeof n === "string" ? n : n.textContent + (n.children ?? []).map(deepText).join(""));
const turns = async (n: number) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
async function until(fn: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400 && !fn(); i++) await turns(1);
  assert.ok(fn(), `never happened: ${what}`);
}
/** Puts the stand-in sanitizer in: the drawn text is then the renderer's HTML string. */
async function withRenderer(run: () => Promise<void>): Promise<void> {
  const path = "../../mission/static/chat-render.mjs";
  const render = await import(path);
  render.useSanitizer((html: string, doc: any) => {
    const n = doc.createElement("div");
    n.textContent = html;
    return n;
  });
  try {
    await run();
  } finally {
    render.useSanitizer(null);
  }
}
const MD = "Here is **bold** news:\n\n| Route | Time |\n|---|---|\n| PIE | 29 min |";
const FAILING_STEPS = [
  { kind: "action", text: "open the page" },
  { kind: "result", text: "page is open", ok: true },
  { kind: "action", text: "click Send" },
  { kind: "result", text: "failed: no field e7", ok: false },
];
const draw = async (messages: any[], openFolds = new Set<string>()) => {
  const sp: any = await import("./sidepanel.ts");
  const api: any = await import("./sidepanel_api.ts");
  sp.renderChat(api.buildChatItems(messages, { thinking: false, openFolds }));
};

test("sidepanel_status: an agent reply is drawn as markdown; owner and approval items stay plain", () =>
  withRenderer(async () => {
    const messages = [
      { msg_id: "o1", role: "owner", text: "show **my** route", at: at() },
      { msg_id: "a1", role: "agent", text: MD, at: at() },
      { msg_id: "a2", role: "agent", text: "Approved: **click Send**.", at: at(), approval: { request_id: "r1", state: "approved", summary: "click Send", decided_at: at() } },
    ];
    await draw(messages);
    const texts = () => withClass($("chat-log"), "assist-msg-text").map(deepText);
    await until(() => texts().some((t) => t.includes("<table>") && t.includes("<strong>bold</strong>")), "the agent reply goes through the renderer");
    assert.ok(texts().includes("show **my** route"), "the owner item stays plain");
    assert.ok(texts().includes("Approved: **click Send**."), "the approval item stays plain");
  }));

test("sidepanel_status: the live steps are one step card, the failed step first", () => {
  idle();
  applyPoll({ messages: [], working: true, steps: FAILING_STEPS });
  const cards = withClass($("chat-log"), "assist-step-card");
  assert.equal(cards.length, 1);
  assert.deepEqual(withClass(cards[0], "assist-step").map(deepText), ["click Send", "failed: no field e7", "open the page", "page is open"]);
  idle();
});

test("sidepanel_status: a finished answer's steps are one step card: the toggle, and the error without opening it", async () => {
  const messages = [{ msg_id: "s1", role: "agent", text: "I could not send it.", at: at(), steps: FAILING_STEPS }];
  await draw(messages);
  let cards = withClass($("chat-log"), "assist-step-card");
  assert.equal(cards.length, 1);
  assert.equal(withClass(cards[0], "assist-steps-toggle").length, 1);
  assert.deepEqual(withClass(cards[0], "assist-step").map(deepText), ["failed: no field e7"]);

  await draw(messages, new Set(["s1"]));
  cards = withClass($("chat-log"), "assist-step-card");
  assert.equal(cards.length, 1);
  assert.equal(withClass(cards[0], "assist-steps-toggle").length, 1);
  const lists = withClass(cards[0], "assist-steps");
  assert.equal(lists.length, 1);
  assert.deepEqual(withClass(lists[0], "assist-step").map(deepText), ["click Send", "failed: no field e7", "open the page", "page is open"]);
});

// Before the next test: that one ends on a 404, after which the panel does not ask again.
test("sidepanel_status: a partial request that never answers does not stop the next turn's reply from streaming", async () => {
  idle();
  const partialRes = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  const hung: Array<(res: Response) => void> = [];
  let body: Record<string, unknown> | null = null; // null: the request stays open
  define("fetch", (input: string) => {
    if (new URL(String(input)).pathname !== "/mission/api/assist/partial") return new Promise<Response>(() => {});
    if (body) return Promise.resolve(partialRes(body));
    return new Promise<Response>((resolve) => void hung.push(resolve));
  });
  const beat = async () => {
    mock.timers.tick(250);
    await turns(20);
  };
  const shown = () => withClass($("chat-log"), "assist-partial-text").map(deepText).join("");
  try {
    applyPoll({ messages: [], working: true });
    for (let i = 0; i < 12 && hung.length === 0; i++) await beat();
    assert.ok(hung.length > 0, "the first turn asked, and its request is open");
    const first = hung[0]!;

    idle();
    await beat();
    body = { active: true, seq: 5, say: "second turn words" };
    applyPoll({ messages: [], working: true });
    for (let i = 0; i < 12 && !shown().includes("second turn words"); i++) await beat();
    assert.ok(shown().includes("second turn words"), "the second turn's words show while the first turn's request is still open");

    body = { active: true, seq: 5 };
    first(partialRes({ active: true, seq: 9, say: "old words" }));
    await turns(20);
    assert.ok(!shown().includes("old words"), "a late answer of the first turn does not draw in the second");
    for (let i = 0; i < 3; i++) await beat();
    assert.ok(!shown().includes("old words"));
    assert.ok(shown().includes("second turn words"));
  } finally {
    // lets every open request end, so the next test starts with none in flight
    for (const resolve of hung) resolve(partialRes({ active: false, seq: 0 }));
    idle();
    await turns(20);
  }
});

test("sidepanel_status: the reply streams in while a turn runs, keeps its text, ends with the turn, and stops asking after a 404", () =>
  withRenderer(async () => {
    idle();
    let status = 200;
    let body: Record<string, unknown> = { active: false, seq: 0 };
    const asked: URL[] = [];
    define("fetch", (input: string) => {
      const url = new URL(String(input));
      if (url.pathname !== "/mission/api/assist/partial") return new Promise<Response>(() => {});
      asked.push(url);
      return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
    });
    const beat = async () => {
      mock.timers.tick(250);
      await turns(20);
    };
    const beatUntil = async (fn: () => boolean, what: string) => {
      for (let i = 0; i < 12 && !fn(); i++) await beat();
      assert.ok(fn(), `never happened: ${what}`);
    };
    const bubbles = () => withClass($("chat-log"), "assist-msg-partial");
    const shown = () => withClass($("chat-log"), "assist-partial-text").map(deepText).join("");

    for (let i = 0; i < 4; i++) await beat();
    assert.equal(asked.length, 0, "no turn, no asking");

    applyPoll({ messages: [], working: true });
    body = { active: true, seq: 1, say: "**Route** found" };
    await beatUntil(() => shown().includes("<strong>Route</strong> found"), "the first words show, drawn as markdown");
    assert.equal(asked[0]!.searchParams.get("screen"), "browser");
    assert.equal(asked[0]!.searchParams.get("since"), "0");
    assert.equal(bubbles().length, 1);

    body = { active: true, seq: 2, say: "**Route** found in 29 min" };
    await beatUntil(() => shown().includes("in 29 min"), "the longer text shows");
    assert.match(shown(), /<strong>Route<\/strong> found in 29 min/);

    body = { active: true, seq: 2 };
    const before = asked.length;
    for (let i = 0; i < 3; i++) await beat();
    assert.ok(asked.length > before, "it keeps asking");
    assert.equal(asked.at(-1)!.searchParams.get("since"), "2");
    assert.match(shown(), /<strong>Route<\/strong> found in 29 min/, "an answer without say keeps the text");

    body = { active: false, seq: 2 };
    await beatUntil(() => bubbles().length === 0, "active:false removes the bubble");

    body = { active: true, seq: 3, say: "almost done" };
    await beatUntil(() => shown().includes("almost done"), "it shows again");
    idle();
    await turns(5);
    assert.equal(bubbles().length, 0, "the bubble is gone when the turn ends");
    const ended = asked.length;
    for (let i = 0; i < 4; i++) await beat();
    assert.equal(asked.length, ended, "no asking after the turn");

    status = 404;
    body = {};
    applyPoll({ messages: [], working: true });
    await beatUntil(() => asked.length > ended, "the next turn asks");
    const refusedAt = asked.length;
    for (let i = 0; i < 8; i++) await beat();
    assert.equal(asked.length, refusedAt, "a 404 stops the asking");
    idle();
  }));
