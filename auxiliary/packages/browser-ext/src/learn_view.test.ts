import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

interface FakeListener {
  (ev: FakeEvent): unknown;
}

interface FakeEvent {
  type: string;
  target: FakeElement;
  currentTarget: FakeElement;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

function matchesSimple(el: FakeElement, part: string): boolean {
  let rest = part.trim();
  if (!rest) return false;
  const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
  if (tagMatch) {
    if (el.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest.length > 0) {
    if (rest.startsWith("#")) {
      const m = rest.match(/^#([a-zA-Z0-9_-]+)/);
      if (!m || el.id !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith(".")) {
      const m = rest.match(/^\.([a-zA-Z0-9_-]+)/);
      if (!m || !el.classList.contains(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("[")) {
      const m = rest.match(/^\[([^=\]]+)(?:="([^"]*)")?\]/);
      if (!m) return false;
      const val = el.getAttribute(m[1]);
      if (val === null) return false;
      if (m[2] !== undefined && val !== m[2]) return false;
      rest = rest.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

function matchesSelector(el: FakeElement, selector: string): boolean {
  return selector.split(",").some((group) => {
    const parts = group.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return false;
    if (!matchesSimple(el, parts[parts.length - 1])) return false;
    let cur = el.parentNode;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (cur && !matchesSimple(cur, parts[i])) cur = cur.parentNode;
      if (!cur) return false;
      cur = cur.parentNode;
    }
    return true;
  });
}

class FakeElement {
  readonly tagName: string;
  readonly ownerDocument: FakeDocument;
  children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  listeners: Record<string, FakeListener[]> = {};
  attributes: Record<string, string> = {};
  dataset: Record<string, string> = {};
  hidden = false;
  disabled = false;
  value = "";
  type = "";
  title = "";
  placeholder = "";
  private _text = "";

  constructor(doc: FakeDocument, tag: string) {
    this.ownerDocument = doc;
    this.tagName = tag.toUpperCase();
  }

  get id(): string {
    return this.attributes.id ?? "";
  }
  set id(v: string) {
    this.attributes.id = v;
    if (v) this.ownerDocument.register(this);
  }

  get className(): string {
    return this.attributes.class ?? "";
  }
  set className(v: string) {
    this.attributes.class = v;
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(v: string | null) {
    this._text = v == null ? "" : String(v);
    for (const c of this.children) c.parentNode = null;
    this.children = [];
  }

  get classList() {
    const get = () => new Set(this.className.split(/\s+/).filter(Boolean));
    const put = (s: Set<string>) => {
      this.className = [...s].join(" ");
    };
    return {
      add: (...cls: string[]) => put(new Set([...get(), ...cls])),
      remove: (...cls: string[]) => {
        const s = get();
        for (const c of cls) s.delete(c);
        put(s);
      },
      toggle: (c: string, force?: boolean) => {
        const s = get();
        const want = force ?? !s.has(c);
        if (want) s.add(c);
        else s.delete(c);
        put(s);
        return want;
      },
      contains: (c: string) => get().has(c),
    };
  }

  setAttribute(name: string, value: string): void {
    const s = String(value);
    this.attributes[name] = s;
    if (name === "id") this.ownerDocument.register(this);
  }

  getAttribute(name: string): string | null {
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
  }

  addEventListener(type: string, fn: FakeListener): void {
    (this.listeners[type] ??= []).push(fn);
  }

  append(...nodes: Array<FakeElement | string>): void {
    for (const n of nodes) {
      if (typeof n === "string") {
        this._text += n;
      } else {
        n.parentNode = this;
        this.children.push(n);
      }
    }
  }

  appendChild(node: FakeElement): FakeElement {
    node.parentNode = this;
    this.children.push(node);
    return node;
  }

  replaceChildren(...nodes: Array<FakeElement | string>): void {
    this._text = "";
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this.append(...nodes);
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (matchesSelector(cur, selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const c of node.children) {
        if (matchesSelector(c, selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  dispatch(type: string, extra: Partial<FakeEvent> = {}): FakeEvent {
    const ev: FakeEvent = {
      type,
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
      ...extra,
    };
    let cur: FakeElement | null = this;
    while (cur && !ev.propagationStopped) {
      ev.currentTarget = cur;
      for (const fn of cur.listeners[type] ?? []) fn(ev);
      cur = cur.parentNode;
    }
    return ev;
  }

  click(): void {
    this.dispatch("click");
  }

  requestSubmit(): void {
    this.dispatch("submit");
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }
}

class FakeDocument {
  activeElement: FakeElement | null = null;
  readonly body: FakeElement;
  private readonly byId = new Map<string, FakeElement>();

  constructor() {
    this.body = new FakeElement(this, "body");
  }

  register(el: FakeElement): void {
    if (el.id) this.byId.set(el.id, el);
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(this, tag);
  }

  getElementById(id: string): FakeElement {
    let el = this.byId.get(id);
    if (!el) {
      el = this.createElement("div");
      el.id = id;
      const learnSection = this.byId.get("learn-section");
      (learnSection && id.startsWith("learn-") ? learnSection : this.body).append(el);
    }
    return el;
  }

  querySelector(selector: string): FakeElement | null {
    return this.body.querySelector(selector);
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.body.querySelectorAll(selector);
  }
}

function buildLearnDom() {
  const doc = new FakeDocument();
  const make = (tag: string, id: string, parent = doc.body): FakeElement => {
    const e = doc.createElement(tag);
    e.id = id;
    parent.append(e);
    return e;
  };
  const learnSection = make("section", "learn-section");
  make("button", "learn-back-btn", learnSection);
  const reviewSlot = make("div", "learn-review-slot", learnSection);
  const canCard = make("div", "learn-can-card", learnSection);
  make("div", "learn-approvals", learnSection);
  make("input", "rec-name-input", learnSection);
  make("button", "watch-learn-btn", learnSection);
  make("div", "learn-timer", learnSection);
  make("p", "learn-msg", learnSection);
  const learnError = make("p", "learn-error", learnSection);
  make("ul", "learn-skills-list", learnSection);
  return { doc, learnSection, reviewSlot, canCard, learnError };
}

async function waitFor<T>(fn: () => T, what: string, ms = 3000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

interface RecordedRequest {
  method: string;
  pathname: string;
  auth: string;
  body?: unknown;
}

async function startLearnServer() {
  const requests: RecordedRequest[] = [];
  let skillsStatus = 200;
  let recording = false;

  const reviewState = {
    id: "rev-1",
    state: "open",
    app: { name: "OSIRIS", origin: "http://127.0.0.1:3000" },
    ops: [
      { id: "op-1", title: "List messages", takes: [], calls: 1, verify: { state: "works" }, choice: null as string | null },
      { id: "op-2", title: "Delete thread", takes: [], calls: 1, verify: { state: "unchecked" }, choice: "drop" as string | null },
    ],
  };

  const skills = [
    {
      id: "skill-1",
      title: "OSIRIS: Check inbox",
      name: "Check inbox",
      app: { name: "OSIRIS", origin: "http://127.0.0.1:3000" },
      steps: 3,
      test: { status: "working" },
    },
    {
      id: "skill-2",
      title: "OSIRIS: Open report",
      name: "Open report",
      app: { name: "OSIRIS", origin: "http://127.0.0.1:3000" },
      steps: 4,
      test: { status: "not_working", reason: "Last run stopped at step 4: the page had changed." },
    },
  ];

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const method = req.method ?? "GET";
      const parsed = raw ? JSON.parse(raw) : undefined;
      requests.push({
        method,
        pathname: url.pathname,
        auth: String(req.headers.authorization ?? ""),
        ...(parsed !== undefined ? { body: parsed } : {}),
      });

      const send = (status: number, body: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(body));
      };

      if (method === "GET" && url.pathname === "/mission/api/assist/learn-reviews") {
        return send(200, {
          messages: [
            {
              msg_id: "rev-msg-1",
              role: "agent",
              text: "Keep or Drop each one, rename if you like, then press Save.",
              at: "2026-12-16T07:00:00.000Z",
              review: reviewState,
            },
          ],
        });
      }

      if (method === "POST" && url.pathname === "/mission/api/assist/learn-review") {
        const op = reviewState.ops.find((o) => o.id === parsed?.op_id);
        if (op && (parsed?.action === "keep" || parsed?.action === "drop")) {
          op.choice = parsed.action;
        }
        return send(200, { review: reviewState });
      }

      if (method === "GET" && url.pathname === "/mission/api/learn/skills") {
        if (skillsStatus === 403) {
          return send(403, { error: { code: "E_FORBIDDEN", message: "Owner only" } });
        }
        return send(200, { skills });
      }

      if (method === "POST" && /^\/mission\/api\/learn\/skills\/[^/]+\/replay$/.test(url.pathname)) {
        return send(200, { status: "done", message: "Ran 3 steps.", steps: [] });
      }

      if (method === "POST" && /^\/mission\/api\/learn\/skills\/[^/]+\/relearn$/.test(url.pathname)) {
        return send(200, { status: "working", message: "Re-learned skill." });
      }

      if (method === "GET" && url.pathname === "/mission/api/browser/learn/status") {
        return send(200, {
          attached: true,
          pane_id: "x-7",
          mode: "advisor",
          api: { learning: false, session: null },
          rec: recording
            ? {
                recording: true,
                session: {
                  id: "lr-1",
                  name: "Check inbox",
                  started_at: new Date().toISOString(),
                  steps: 2,
                  secrets: 0,
                },
              }
            : { recording: false, session: null },
          approvals: [],
        });
      }

      if (method === "POST" && url.pathname === "/mission/api/browser/learn/watch/start") {
        recording = true;
        return send(200, {
          rec: { session: { id: "lr-1", name: parsed?.name ?? "Skill", started_at: new Date().toISOString(), steps: 0, secrets: 0 } },
          api: { session: { id: "la-1", started_at: new Date().toISOString(), calls: 0 } },
        });
      }

      if (method === "POST" && url.pathname === "/mission/api/browser/learn/rec/stop") {
        recording = false;
        return send(200, { ok: true, saved: true });
      }

      if (method === "POST" && url.pathname === "/mission/api/browser/learn/api/stop") {
        return send(200, { ok: true });
      }

      send(404, { error: { code: "E_NOT_FOUND", message: "Not found" } });
    });
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    origin,
    requests,
    setSkillsStatus: (s: number) => {
      skillsStatus = s;
    },
    setRecording: (r: boolean) => {
      recording = r;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

test("learn_view helpers: isSkillStopped, formatSkillSubline, fetchLearnedSkills, runLearnedSkill", async () => {
  const mod = await import("./learn_view.ts");
  assert.equal(typeof mod.createLearnView, "function");
  assert.equal(typeof mod.isSkillStopped, "function");
  assert.equal(typeof mod.formatSkillSubline, "function");
  assert.equal(typeof mod.fetchLearnedSkills, "function");
  assert.equal(typeof mod.runLearnedSkill, "function");

  const workingSkill = {
    id: "skill-1",
    title: "OSIRIS: Check inbox",
    name: "Check inbox",
    app: { name: "OSIRIS", origin: "http://127.0.0.1:3000" },
    steps: 3,
    test: { status: "working" as const },
  };
  const stoppedSkill = {
    id: "skill-2",
    title: "OSIRIS: Open report",
    name: "Open report",
    app: { name: "OSIRIS", origin: "http://127.0.0.1:3000" },
    steps: 4,
    test: { status: "not_working" as const, reason: "Last run stopped at step 4: the page had changed." },
  };

  assert.equal(mod.isSkillStopped(workingSkill), false);
  assert.equal(mod.isSkillStopped(stoppedSkill), true);
  assert.ok(mod.formatSkillSubline(stoppedSkill).includes("Last run stopped at step 4: the page had changed."));
  assert.ok(mod.formatSkillSubline(workingSkill).length > 0);

  const srv = await startLearnServer();
  try {
    const list = await mod.fetchLearnedSkills({ nodeOrigin: srv.origin, sessionToken: "tok-1" });
    assert.equal(list.length, 2);

    await mod.runLearnedSkill({
      nodeOrigin: srv.origin,
      sessionToken: "tok-1",
      skillId: "skill-1",
      paneId: "x-7",
    });
    assert.ok(
      srv.requests.some((r) => r.method === "POST" && r.pathname === "/mission/api/learn/skills/skill-1/replay" && r.auth === "Bearer tok-1"),
      "runLearnedSkill posts /replay with bearer token",
    );

    srv.setSkillsStatus(403);
    const forbiddenList = await mod.fetchLearnedSkills({ nodeOrigin: srv.origin, sessionToken: "tok-1" });
    assert.deepEqual(forbiddenList, [], "403 degrades gracefully to empty list");
  } finally {
    await srv.close();
  }
});

test("createLearnView renders Keep/Drop review card, skills with Run/Try again, and degrades gracefully on 403", async () => {
  const { createLearnView } = await import("./learn_view.ts");
  const srv = await startLearnServer();
  try {
    const { doc, learnSection, reviewSlot, learnError } = buildLearnDom();
    const view = createLearnView({
      doc: doc as unknown as Document,
      node: () => ({ nodeOrigin: srv.origin, sessionToken: "tok-1", status: "connected" }),
      activeTab: () => ({ tab_id: 7, title: "OSIRIS", url: "http://127.0.0.1:3000/" }),
      onRecordingChange: () => {},
    });

    await view.refresh();

    // Keep/Drop review card in #learn-review-slot
    await waitFor(() => reviewSlot.querySelectorAll("button").some((b) => b.textContent === "Keep"), "Keep/Drop review card in #learn-review-slot");
    assert.ok(reviewSlot.textContent.includes("List messages"), "review card renders op title");
    assert.ok(reviewSlot.querySelectorAll("button").some((b) => b.textContent === "Drop"), "review card renders Drop button");

    // Skills rendered with Run and Try again (for not_working)
    await waitFor(
      () => learnSection.querySelectorAll("button").some((b) => b.textContent === "Run"),
      "skills learned with Run button",
    );
    assert.ok(learnSection.textContent.includes("Check inbox"), "working skill rendered");
    assert.ok(learnSection.textContent.includes("Open report"), "not_working skill rendered");
    assert.ok(learnSection.textContent.includes("Last run stopped at step 4: the page had changed."), "not_working reason rendered");

    const runBtn = learnSection.querySelectorAll("button").find((b) => b.textContent === "Run");
    assert.ok(runBtn, "Run button should exist");
    runBtn.click();
    await waitFor(
      () => srv.requests.some((r) => r.method === "POST" && r.pathname === "/mission/api/learn/skills/skill-1/replay"),
      "POST /replay after clicking Run",
    );

    const tryAgainBtn = learnSection.querySelectorAll("button").find((b) => b.textContent === "Try again");
    assert.ok(tryAgainBtn, "Try again button should exist for not_working skill");
    tryAgainBtn.click();
    await waitFor(
      () => srv.requests.some((r) => r.method === "POST" && r.pathname === "/mission/api/learn/skills/skill-2/relearn"),
      "POST /relearn after clicking Try again",
    );

    // 403 on /mission/api/learn/skills degrades gracefully with empty list and no error thrown
    srv.setSkillsStatus(403);
    await view.refresh();
    assert.equal(learnError.textContent, "", "no error shown on 403");
    assert.equal(
      learnSection.querySelectorAll("button").filter((b) => b.textContent === "Run" || b.textContent === "Try again").length,
      0,
      "empty skill list rendered on 403",
    );
  } finally {
    await srv.close();
  }
});

test("createLearnView hides learn-can-card while recording and notifies onRecordingChange", async () => {
  const { createLearnView } = await import("./learn_view.ts");
  const srv = await startLearnServer();
  try {
    const { doc, canCard } = buildLearnDom();
    const recordingStates: boolean[] = [];

    const view = createLearnView({
      doc: doc as unknown as Document,
      node: () => ({ nodeOrigin: srv.origin, sessionToken: "tok-1", status: "connected" }),
      activeTab: () => ({ tab_id: 7, title: "OSIRIS", url: "http://127.0.0.1:3000/" }),
      onRecordingChange: (recording: boolean) => {
        recordingStates.push(recording);
      },
    });

    // Idle
    srv.setRecording(false);
    await view.refresh();
    assert.equal(canCard.hidden, false, "learn-can-card visible when idle");
    assert.equal(recordingStates.at(-1), false, "onRecordingChange receives false when idle");

    // Recording
    srv.setRecording(true);
    await view.refresh();
    assert.equal(canCard.hidden, true, "learn-can-card hidden while recording");
    assert.equal(recordingStates.at(-1), true, "onRecordingChange receives true while recording");

    // Back to idle
    srv.setRecording(false);
    await view.refresh();
    assert.equal(canCard.hidden, false, "learn-can-card visible again when idle");
    assert.equal(recordingStates.at(-1), false, "onRecordingChange receives false again when idle");
  } finally {
    await srv.close();
  }
});
