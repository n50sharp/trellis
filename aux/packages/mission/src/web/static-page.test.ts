// Static page & DOM behavior tests for /mission/ (spec 009 design decisions 5, 6, 7; tasks.md T105).
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterEach, test } from "node:test";
import { pathToFileURL } from "node:url";
import "../../static/mission.test.mjs";
import "../../static/startup.test.mjs";
import "../../static/static-css.test.mjs";

import { MISSION_STATIC_DIR } from "../index.ts";
import {
  createMissionHandler,
  MissionWebError,
  type CreateMissionInput,
  type EditPlanInput,
  type MissionPlan,
  type MissionRecord,
  type MissionWebService,
  type StartMissionResult,
} from "./index.ts";

interface FakeEl {
  id: string;
  tagName: string;
  textContent: string;
  className: string;
  value: string;
  type: string;
  placeholder: string;
  disabled: boolean;
  selected: boolean;
  children: FakeEl[];
  attrs: Record<string, string>;
  classList: {
    set: Set<string>;
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
    contains: (cls: string) => boolean;
  };
  listeners: Map<string, Array<(ev: unknown) => void>>;
  addEventListener: (type: string, fn: (ev: unknown) => void) => void;
  dispatch: (type: string, ev?: unknown) => void;
  appendChild: (child: FakeEl) => FakeEl;
  setAttribute: (k: string, v: string) => void;
  focus: () => void;
}

function makeFakeDom() {
  const elements = new Map<string, FakeEl>();
  const makeEl = (id: string, tagName = "div"): FakeEl => {
    let text = "";
    const cls = new Set<string>();
    const el: FakeEl = {
      id,
      tagName,
      get textContent() {
        return text;
      },
      set textContent(v: string) {
        text = String(v);
        el.children = [];
      },
      className: "",
      value: "",
      type: "",
      placeholder: "",
      disabled: false,
      selected: false,
      children: [],
      attrs: {},
      classList: {
        set: cls,
        add(...items: string[]) {
          for (const c of items) cls.add(c);
        },
        remove(...items: string[]) {
          for (const c of items) cls.delete(c);
        },
        contains(c: string) {
          return cls.has(c);
        },
      },
      listeners: new Map(),
      addEventListener(type, fn) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      },
      dispatch(type, ev = { preventDefault() {} }) {
        for (const fn of this.listeners.get(type) ?? []) {
          fn(ev);
        }
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      setAttribute(k, v) {
        this.attrs[k] = v;
      },
      focus() {},
    };
    return el;
  };

  const document = {
    getElementById(id: string) {
      let el = elements.get(id);
      if (!el) {
        el = makeEl(id);
        elements.set(id, el);
      }
      return el;
    },
    createElement(tag: string) {
      return makeEl("", tag);
    },
  };

  return { document, elements };
}

class InMemService implements MissionWebService {
  missions = new Map<string, MissionRecord>();
  plans = new Map<string, MissionPlan>();
  private seq = 0;

  listMissions(): MissionRecord[] {
    return [...this.missions.values()];
  }

  createMission(input: CreateMissionInput, actor?: string): { mission: MissionRecord } {
    this.seq += 1;
    const id = `m-ui-${this.seq}`;
    const f = input.fields ?? {};
    const mission: MissionRecord = {
      mission_id: id,
      text: input.text,
      objective: f.objective ?? input.text,
      success_criteria: f.success_criteria ?? [],
      scope: f.scope ?? "",
      area_asset: f.area_asset,
      apps: f.apps ?? [],
      time_window: f.time_window ?? null,
      constraints: f.constraints ?? [],
      interests: f.interests ?? [],
      state: "draft",
      plan_revision: 0,
      planned_by: actor,
      created_at: "2026-11-24T00:00:00Z",
    };
    this.missions.set(id, mission);
    return { mission };
  }

  getPlan(missionId: string): { mission: MissionRecord; plan: MissionPlan | null } | null {
    const mission = this.missions.get(missionId);
    if (!mission) return null;
    return { mission, plan: this.plans.get(missionId) ?? null };
  }

  editPlan(input: EditPlanInput, actor?: string): { revision: number; plan: MissionPlan } {
    const mission = this.missions.get(input.mission_id);
    if (!mission) throw new MissionWebError("E_NOT_FOUND", "not found");
    const cur = this.plans.get(input.mission_id)?.revision ?? mission.plan_revision ?? 0;
    if (input.revision !== cur) throw new MissionWebError("E_CONFLICT", "stale revision");
    const next = cur + 1;
    const plan: MissionPlan = {
      mission_id: input.mission_id,
      revision: next,
      steps: input.steps,
      planned_by: actor,
    };
    this.plans.set(input.mission_id, plan);
    mission.plan_revision = next;
    mission.state = "planned";
    return { revision: next, plan };
  }

  startMission(missionId: string): StartMissionResult {
    const mission = this.missions.get(missionId);
    if (!mission) throw new MissionWebError("E_NOT_FOUND", "not found");
    const plan = this.plans.get(missionId);
    if (!plan || plan.steps.length === 0) throw new MissionWebError("E_CONFLICT", "no steps");
    mission.state = "running";
    return {
      mission_id: missionId,
      state: "running",
      task_ids: plan.steps.map((s) => `t-${s.step_no}`),
    };
  }
}

const openServers: http.Server[] = [];

afterEach(async () => {
  while (openServers.length > 0) {
    const s = openServers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
});

test("static/index.html links ember.css first, keeps board.mjs, loads mission.mjs, and has required layout IDs", () => {
  const htmlPath = path.join(MISSION_STATIC_DIR, "index.html");
  const jsPath = path.join(MISSION_STATIC_DIR, "mission.mjs");
  const cssPath = path.join(MISSION_STATIC_DIR, "mission.css");

  assert.ok(fs.existsSync(htmlPath), "static/index.html must exist");
  assert.ok(fs.existsSync(jsPath), "static/mission.mjs must exist");
  assert.ok(fs.existsSync(cssPath), "static/mission.css must exist");

  const html = fs.readFileSync(htmlPath, "utf8");
  const js = fs.readFileSync(jsPath, "utf8");
  const css = fs.readFileSync(cssPath, "utf8");

  // ember.css must be linked before mission.css
  const emberIdx = html.indexOf("theme/ember.css");
  const missionCssIdx = html.indexOf("mission.css");
  assert.ok(emberIdx !== -1, "index.html must link theme/ember.css");
  assert.ok(missionCssIdx !== -1, "index.html must link mission.css");
  assert.ok(emberIdx < missionCssIdx, "theme/ember.css must be linked first");

  // Wave-0 board.mjs preserved, plus mission.mjs
  assert.match(html, /<script type="module" src="\.\/board\.mjs"><\/script>/);
  assert.match(html, /<script type="module" src="\.\/mission\.mjs"><\/script>/);

  // Required shell & mount points: #tabs, #tab-mission, #kanban above #chat
  for (const id of [
    "mission-picker",
    "new-mission-btn",
    "owner-login",
    "tabs",
    "tab-mission",
    "kanban",
    "chat",
    "goal-text",
    "field-objective",
    "field-scope",
    "field-area-asset",
    "criteria-list",
    "apps-list",
    "constraints-list",
    "interests-list",
    "plan-steps-list",
    "btn-create-mission",
    "btn-save-plan",
    "btn-start-mission",
  ]) {
    assert.ok(html.includes(`id="${id}"`), `index.html missing #${id}`);
  }

  const tabsPos = html.indexOf('id="tabs"');
  const tabMissionPos = html.indexOf('id="tab-mission"');
  const kanbanPos = html.indexOf('id="kanban"');
  const chatPos = html.indexOf('id="chat"');
  assert.ok(tabsPos < tabMissionPos, "#tabs must precede #tab-mission");
  assert.ok(kanbanPos > tabMissionPos && kanbanPos < chatPos, "#kanban must sit inside #tab-mission above #chat");

  // Strict text-only rendering: zero HTML-injection sinks in mission.mjs and plan-steps.mjs
  const planStepsJs = fs.readFileSync(path.join(MISSION_STATIC_DIR, "plan-steps.mjs"), "utf8");
  for (const [name, src] of [
    ["mission.mjs", js],
    ["plan-steps.mjs", planStepsJs],
  ] as const) {
    assert.equal(/innerHTML/i.test(src), false, `${name} must never use innerHTML`);
    assert.equal(/outerHTML/i.test(src), false, `${name} must never use outerHTML`);
    assert.equal(/insertAdjacentHTML/i.test(src), false, `${name} must never use insertAdjacentHTML`);
    assert.equal(/document\.write/i.test(src), false, `${name} must never use document.write`);
    assert.match(src, /\.textContent\b/, `${name} must set DOM text via textContent`);
  }

  // mission.css uses ember.css tokens and does not override body/html background
  assert.match(css, /var\(--/);
  assert.equal(
    /\b(?:html|body)[^{]*\{[^}]*\bbackground(?:-color|-image)?\s*:/i.test(css),
    false,
    "mission.css must not set another background on html/body (ember.css owns the backdrop)",
  );

  // Required API routes wired in mission.mjs
  assert.match(js, /\/mission\/api/);
  assert.match(js, /\/missions/);
  assert.match(js, /\/plan/);
  assert.match(js, /\/start/);
});

test("mission.mjs drives create from plain words + fields, plan review/edit with machine picker, and start against routes", async () => {
  const svc = new InMemService();
  const missionHandler = createMissionHandler({ service: svc });
  const server = http.createServer(async (req, res) => {
    if (req.url === "/mission/api/machines" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          machines: [
            { node_id: "ryzen", host: "ryzen", role: "overlord", online: true },
            { node_id: "m-alpha", host: "effibit01", role: "minion", online: true },
            { node_id: "m-off", host: "trellis-demo-mn", role: "minion", online: false },
          ],
        }),
      );
      return;
    }
    await missionHandler.handle(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  openServers.push(server);
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const { document, elements } = makeFakeDom();
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevFetch = globalThis.fetch;

  (globalThis as Record<string, unknown>).document = document;
  (globalThis as Record<string, unknown>).window = { location: { search: "" } };
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    const target = url.startsWith("/") ? `${baseUrl}${url}` : url;
    const headers = new Headers(init?.headers);
    headers.set("Trellis-Login", "owner@ts.net");
    return prevFetch(target, { ...init, headers });
  }) as typeof fetch;

  const waitFor = async (check: () => boolean, label: string) => {
    const deadline = Date.now() + 1000;
    while (!check()) {
      if (Date.now() > deadline) {
        throw new Error(`timed out waiting for: ${label}`);
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    }
  };

  try {
    const modUrl = `${pathToFileURL(path.join(MISSION_STATIC_DIR, "mission.mjs")).href}?t=${Date.now()}`;
    await import(modUrl);
    await waitFor(() => elements.get("owner-login")?.textContent === "owner@ts.net", "owner-login");

    // Fill plain words + structured fields and submit create form
    elements.get("goal-text")!.value = "Watch portal for errors overnight";
    elements.get("field-objective")!.value = "Monitor portal health";
    elements.get("field-area-asset")!.value = "portal-prod";
    elements.get("field-scope")!.value = "read-only";
    elements.get("field-window-from")!.value = "20:00";
    elements.get("field-window-to")!.value = "06:00";
    elements.get("field-window-tz")!.value = "UTC";
    elements.get("criteria-input")!.value = "Flag HTTP 500 spikes";
    elements.get("btn-add-criterion")!.dispatch("click");
    elements.get("app-source")!.value = "web";
    elements.get("app-id")!.value = "portal";
    elements.get("app-target")!.value = "https://portal.example.test";
    elements.get("btn-add-app")!.dispatch("click");
    elements.get("constraint-input")!.value = "No state changes";
    elements.get("btn-add-constraint")!.dispatch("click");
    elements.get("interest-input")!.value = "5xx errors";
    elements.get("btn-add-interest")!.dispatch("click");

    elements.get("create-form")!.dispatch("submit", { preventDefault() {} });
    await waitFor(() => elements.get("review-objective")?.textContent === "Monitor portal health", "mission created");

    assert.equal(svc.missions.size, 1);
    assert.equal(elements.get("review-objective")?.textContent, "Monitor portal health");
    assert.equal(elements.get("review-criteria")?.textContent, "Flag HTTP 500 spikes");
    assert.match(elements.get("review-apps")?.textContent ?? "", /portal\.example\.test/);

    // Add a step in #kanban, edit instruction/assignee (machine picker)/app, save plan, then start
    elements.get("btn-add-step")!.dispatch("click");
    const stepRows = elements.get("plan-steps-list")!.children;
    assert.equal(stepRows.length, 1);
    const rowInputs = stepRows[0]!.children.filter((c) => c.tagName === "input");
    const rowSelects = stepRows[0]!.children.filter((c) => c.tagName === "select");
    assert.equal(rowInputs.length, 2);
    assert.equal(rowSelects.length, 1);
    const picker = rowSelects[0]!;
    assert.deepEqual(
      picker.children.map((o) => ({ value: o.value, label: o.textContent })),
      [
        { value: "capability:web", label: "Any machine that can" },
        { value: "minion:ryzen", label: "ryzen" },
        { value: "minion:m-alpha", label: "effibit01" },
      ],
    );
    rowInputs[0]!.value = "Open portal and inspect health page";
    rowInputs[0]!.dispatch("input");
    picker.value = "minion:m-alpha";
    picker.dispatch("change");
    rowInputs[1]!.value = "https://portal.example.test";
    rowInputs[1]!.dispatch("input");

    elements.get("btn-save-plan")!.dispatch("click");
    await waitFor(() => elements.get("mission-state")?.textContent === "planned", "plan saved");
    assert.equal(elements.get("plan-revision")?.textContent, "rev 1");
    assert.equal(elements.get("mission-state")?.textContent, "planned");
    const missionId = [...svc.missions.keys()][0]!;
    assert.equal(svc.plans.get(missionId)?.steps[0]?.assignee, "minion:m-alpha");

    // Changing picker on a planned mission to "Any machine that can" saves capability:web through PUT /plan
    const pickerRev1 = elements.get("plan-steps-list")!.children[0]!.children.find((c) => c.tagName === "select")!;
    pickerRev1.value = "capability:web";
    pickerRev1.dispatch("change");
    await waitFor(() => elements.get("plan-revision")?.textContent === "rev 2", "picker auto-saved rev 2");
    assert.equal(svc.plans.get(missionId)?.steps[0]?.assignee, "capability:web");

    // Revision conflict is still refused with 409
    const staleRes = await prevFetch(`${baseUrl}/mission/api/${missionId}/plan`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        revision: 0,
        steps: [{ step_no: 1, instruction: "stale", assignee: "minion:m-alpha" }],
      }),
    });
    assert.equal(staleRes.status, 409);

    elements.get("btn-start-mission")!.dispatch("click");
    await waitFor(() => elements.get("mission-state")?.textContent === "running", "mission started");
    assert.equal(elements.get("mission-state")?.textContent, "running");
    assert.match(elements.get("plan-feedback")?.textContent ?? "", /Started \(running, 1 tasks\)/);
  } finally {
    (globalThis as Record<string, unknown>).window = prevWindow;
    (globalThis as Record<string, unknown>).document = prevDocument;
    globalThis.fetch = prevFetch;
  }
});

test("R56: GET /mission/static/img/startup.jpg, startup.mjs, and startup.css are served with right content types", async () => {
  const missionHandler = createMissionHandler({ service: null });
  const server = http.createServer((req, res) => {
    void missionHandler.handle(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const imgRes = await fetch(`${baseUrl}/mission/static/img/startup.jpg`);
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.headers.get("content-type"), "image/jpeg");
    const imgBytes = new Uint8Array(await imgRes.arrayBuffer());
    assert.ok(imgBytes.byteLength > 1000 && imgBytes.byteLength < 300 * 1024, "startup.jpg should be non-empty and under 300 KB");

    const jsRes = await fetch(`${baseUrl}/mission/static/startup.mjs`);
    assert.equal(jsRes.status, 200);
    assert.equal(jsRes.headers.get("content-type"), "text/javascript; charset=utf-8");

    const cssRes = await fetch(`${baseUrl}/mission/static/startup.css`);
    assert.equal(cssRes.status, 200);
    assert.equal(cssRes.headers.get("content-type"), "text/css; charset=utf-8");

    const bgRes = await fetch(`${baseUrl}/mission/static/background.css`);
    assert.equal(bgRes.status, 200);
    assert.equal(bgRes.headers.get("content-type"), "text/css; charset=utf-8");
    const bgCss = await bgRes.text();
    assert.doesNotMatch(bgCss, /0\.78|0\.86/, "D31: overlay must stay light enough to see the picture");
    assert.match(bgCss, /linear-gradient\(rgba\(28, 18, 13, 0\.40\), rgba\(20, 12, 8, 0\.56\)\)/, "D37: overlay back to 0.40-0.56 so the war-room picture shows");
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("R70/D35: GET /mission/static/start-bar.css is served as CSS and operate.html links it", async () => {
  const missionHandler = createMissionHandler({ service: null });
  const server = http.createServer((req, res) => {
    void missionHandler.handle(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const cssRes = await fetch(`${baseUrl}/mission/static/start-bar.css`);
    assert.equal(cssRes.status, 200);
    assert.equal(cssRes.headers.get("content-type"), "text/css; charset=utf-8");
    assert.match(await cssRes.text(), /\.start-bar/);
    const htmlRes = await fetch(`${baseUrl}/mission/static/operate.html`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /href="\.\/start-bar\.css"/);
    assert.match(html, /id="start-mission-btn"/);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
