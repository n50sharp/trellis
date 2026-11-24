// Minimal DOM for node tests of the /mission/ static modules (kanban.mjs, tabs.mjs). Only what they use.

type Listener = (ev: FakeEvent) => void;

export interface FakeEvent {
  type: string;
  key?: string;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
  target?: FakeElement;
}

function makeEvent(type: string, extra: Partial<FakeEvent> = {}): FakeEvent {
  return {
    type,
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
}

export class FakeElement {
  readonly tagName: string;
  readonly ownerDocument: FakeDocument;
  children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  readonly attrs = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  hidden = false;
  private text = "";
  private readonly listeners = new Map<string, Listener[]>();
  /** Set when anything writes innerHTML (the modules must never do this). */
  innerHTMLWrites = 0;

  constructor(doc: FakeDocument, tag: string) {
    this.ownerDocument = doc;
    this.tagName = tag.toUpperCase();
  }

  get id(): string {
    return this.attrs.get("id") ?? "";
  }
  set id(v: string) {
    this.attrs.set("id", v);
  }
  get className(): string {
    return this.attrs.get("class") ?? "";
  }
  set className(v: string) {
    this.attrs.set("class", v);
  }
  get href(): string {
    return this.attrs.get("href") ?? "";
  }
  set href(v: string) {
    this.attrs.set("href", v);
  }
  set type(v: string) {
    this.attrs.set("type", v);
  }
  set title(v: string) {
    this.attrs.set("title", v);
  }
  set tabIndex(v: number) {
    this.attrs.set("tabindex", String(v));
  }
  set disabled(v: boolean) {
    if (v) this.attrs.set("disabled", "");
    else this.attrs.delete("disabled");
  }
  get disabled(): boolean {
    return this.attrs.has("disabled");
  }
  set innerHTML(_v: string) {
    this.innerHTMLWrites++;
  }

  get classList() {
    const get = () => new Set(this.className.split(/\s+/).filter(Boolean));
    const put = (s: Set<string>) => (this.className = [...s].join(" "));
    return {
      add: (...c: string[]) => put(new Set([...get(), ...c])),
      remove: (...c: string[]) => {
        const s = get();
        for (const x of c) s.delete(x);
        put(s);
      },
      toggle: (c: string, on?: boolean) => {
        const s = get();
        const want = on ?? !s.has(c);
        if (want) s.add(c);
        else s.delete(c);
        put(s);
        return want;
      },
      contains: (c: string) => get().has(c),
    };
  }

  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this.text = String(v ?? "");
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  append(...nodes: Array<FakeElement | string>): void {
    for (const n of nodes) {
      if (typeof n === "string") {
        const t = this.ownerDocument.createElement("#text");
        t.textContent = n;
        this.appendChild(t);
      } else this.appendChild(n);
    }
  }
  appendChild(n: FakeElement): FakeElement {
    if (n.parentNode) n.parentNode.children = n.parentNode.children.filter((c) => c !== n);
    n.parentNode = this;
    this.children.push(n);
    return n;
  }
  replaceChildren(...nodes: FakeElement[]): void {
    this.textContent = "";
    this.append(...nodes);
  }
  remove(): void {
    if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    this.parentNode = null;
  }
  addEventListener(type: string, fn: Listener): void {
    const l = this.listeners.get(type) ?? [];
    l.push(fn);
    this.listeners.set(type, l);
  }
  dispatch(type: string, extra: Partial<FakeEvent> = {}): FakeEvent {
    const ev = makeEvent(type, { target: this, ...extra });
    for (let el: FakeElement | null = this; el && !ev.propagationStopped; el = el.parentNode) {
      for (const fn of el.listeners.get(type) ?? []) fn(ev);
    }
    return ev;
  }
  click(): FakeEvent {
    return this.dispatch("click");
  }

  /** Every descendant (depth first). */
  all(): FakeElement[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
  /** Supports `#id`, `.class`, `tag` and `[attr]` / `[attr=value]`. */
  matches(sel: string): boolean {
    if (sel.startsWith("#")) return this.id === sel.slice(1);
    if (sel.startsWith(".")) return this.classList.contains(sel.slice(1));
    const m = /^\[([\w-]+)(?:="?([^"\]]*)"?)?\]$/.exec(sel);
    if (m) return this.attrs.has(m[1]) && (m[2] === undefined || this.attrs.get(m[1]) === m[2]);
    return this.tagName === sel.toUpperCase();
  }
  querySelector(sel: string): FakeElement | null {
    return this.all().find((e) => e.matches(sel)) ?? null;
  }
  querySelectorAll(sel: string): FakeElement[] {
    return this.all().filter((e) => e.matches(sel));
  }
}

export class FakeDocument {
  readonly body: FakeElement;
  constructor() {
    this.body = new FakeElement(this, "body");
  }
  createElement(tag: string): FakeElement {
    return new FakeElement(this, tag);
  }
  getElementById(id: string): FakeElement | null {
    return this.body.querySelector(`#${id}`);
  }
}

/** A window-like location with a writable hash, for tabs.mjs. */
export function fakeLocation(hash = ""): { hash: string } {
  return { hash };
}
