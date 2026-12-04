// A fixture page for the learn tests: a small map app with a Layers menu. Elements have boxes; a click on a box (by
// point, or by ref) changes the page, so a recording and a replay see the same behaviour.
import { elementAt } from "./recorder.ts";
import type { Box, ExecAction, ExecResult, LearnPanePort, LearnStorePort, PaneRef, PaneView, ReplayAs, StoredSkill } from "./types.ts";

export interface El {
  ref: string;
  role: string;
  name: string;
  box: Box;
  sensitive?: boolean;
  /** only while this menu is open */
  inMenu?: boolean;
}

export const LAYOUT_A: El[] = [
  { ref: "e1", role: "button", name: "Layers", box: { x: 20, y: 20, w: 80, h: 30 } },
  { ref: "e2", role: "textbox", name: "Search places", box: { x: 120, y: 20, w: 200, h: 30 } },
  { ref: "e3", role: "textbox", name: "Password", box: { x: 120, y: 60, w: 200, h: 30 }, sensitive: true },
  { ref: "e4", role: "option", name: "Cloud layer", box: { x: 20, y: 60, w: 120, h: 24 }, inMenu: true },
  { ref: "e5", role: "option", name: "Traffic layer", box: { x: 20, y: 90, w: 120, h: 24 }, inMenu: true },
];

/** The same page after a redesign: everything moved, one extra button above Layers. */
export const LAYOUT_B: El[] = [
  { ref: "e1", role: "button", name: "Help", box: { x: 20, y: 20, w: 60, h: 30 } },
  { ref: "e2", role: "button", name: "Layers", box: { x: 400, y: 300, w: 90, h: 34 } },
  { ref: "e3", role: "textbox", name: "Search places", box: { x: 600, y: 20, w: 200, h: 30 } },
  { ref: "e4", role: "option", name: "Traffic layer", box: { x: 400, y: 340, w: 120, h: 24 }, inMenu: true },
  { ref: "e5", role: "option", name: "Cloud layer", box: { x: 400, y: 370, w: 120, h: 24 }, inMenu: true },
];

export class FixturePane implements LearnPanePort {
  url = "http://maps.test:8080/world";
  viewport = { w: 1280, h: 720 };
  menuOpen = false;
  cloud = false;
  clicked: string[] = [];
  typed: Array<{ into: string; text: string }> = [];
  keys: string[] = [];
  scrolls: Array<{ dx: number; dy: number }> = [];
  navigated: string[] = [];
  execAs: ReplayAs[] = [];
  actions: ExecAction[] = [];
  focus = "";
  elements: El[];
  appName: string;
  constructor(elements: El[] = LAYOUT_A, appName = "World map") {
    this.elements = elements;
    this.appName = appName;
  }

  private visible(): El[] {
    return this.elements.filter((e) => !e.inMenu || this.menuOpen);
  }

  async view(): Promise<PaneView> {
    const refs: PaneRef[] = this.visible().map((e) => ({ ref: e.ref, role: e.role, name: e.name, box: e.box, ...(e.sensitive ? { sensitive: true } : {}) }));
    return { url: this.url, title: this.appName, viewport: this.viewport, refs };
  }

  app(paneId: string): { name: string; origin: string } | null {
    return paneId === "p1" ? { name: this.appName, origin: new URL(this.url).origin } : null;
  }

  /** What the owner's hand does: a click at a point (the recording tests call this next to the recorder). */
  clickAt(x: number, y: number): void {
    const hit = elementAt(this.visible().map((e) => ({ ref: e.ref, role: e.role, name: e.name, box: e.box })), x, y);
    this.activate(hit?.name ?? "");
  }

  private activate(name: string): void {
    this.clicked.push(name);
    this.focus = name;
    if (name === "Layers") this.menuOpen = !this.menuOpen;
    if (name === "Cloud layer") {
      this.cloud = true;
      this.menuOpen = false;
    }
  }

  async exec(_paneId: string, a: ExecAction, as: ReplayAs): Promise<ExecResult> {
    this.execAs.push(as);
    this.actions.push(a);
    if (a.kind === "click") {
      if (a.ref) {
        const el = this.visible().find((e) => e.ref === a.ref);
        if (!el) return { ok: false, error: `no such ref ${a.ref}` };
        this.activate(el.name);
      } else if (a.x !== undefined && a.y !== undefined) this.clickAt(a.x, a.y);
      else return { ok: false, error: "click needs a target" };
    } else if (a.kind === "type") {
      this.typed.push({ into: this.focus, text: a.text });
    } else if (a.kind === "key") this.keys.push(a.key);
    else if (a.kind === "scroll") this.scrolls.push({ dx: a.dx, dy: a.dy });
    else if (a.kind === "navigate") {
      this.navigated.push(a.url);
      this.url = a.url;
      this.menuOpen = false; // D96: opening an address loads the page fresh: the menu is closed again
    }
    return { ok: true };
  }
}

/** In-memory stand-in for the skills store. */
export class MemStore implements LearnStorePort {
  files = new Map<string, string>();
  archived = new Set<string>();
  /** D97: supporting files, by "<skill id>/<path>" */
  extra = new Map<string, string>();
  async writeFile(id: string, relPath: string, content: string): Promise<void> {
    if (!this.files.has(id)) throw new Error("missing");
    this.extra.set(`${id}/${relPath}`, content);
  }
  async create(id: string, text: string): Promise<void> {
    if (this.files.has(id)) throw new Error("exists");
    this.files.set(id, text);
  }
  async list(): Promise<StoredSkill[]> {
    return [...this.files].filter(([id]) => !this.archived.has(id)).map(([id, text]) => ({ id, text }));
  }
  async patch(id: string, oldText: string, newText: string): Promise<void> {
    const t = this.files.get(id);
    if (t === undefined) throw new Error("missing");
    const n = t.split(oldText).length - 1;
    if (n !== 1) throw new Error(`old text found ${n} times: ${oldText.slice(0, 60)}`);
    this.files.set(id, t.replace(oldText, () => newText));
  }
  async archive(id: string): Promise<void> {
    this.archived.add(id);
  }
}
