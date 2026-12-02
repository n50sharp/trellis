// One real EventSource per URL, shared by every component on the page.
// A browser allows 6 HTTP/1.1 connections per host; the Operation page mounted six components that each opened
// /mission/api/stream, which used every connection and left the terminal POST (and every fetch after it) waiting.
// Components only call addEventListener(type, fn) and close(); this gives them exactly that.
// D66 (v0.11.7): one shared class per real EventSource class for the whole page, and every component asks for it
// (pageEventSource), so a component that is mounted without an EventSource still joins the one page stream.
const perBase = new WeakMap(); // real class -> shared class
export function makeSharedEventSource(Base) {
  if (typeof Base !== "function") return Base;
  if (Base.isSharedEventSource) return Base;
  const have = perBase.get(Base);
  if (have) return have;
  const made = buildShared(Base);
  perBase.set(Base, made);
  return made;
}

/**
 * The EventSource class a component should use: the one it was given (wrapped, so it joins the page stream), or the
 * browser's own EventSource when none was given. null/undefined with no browser EventSource stays null.
 * Pass `{ keepNull: true }` to keep an explicit null as "no stream" (terminal).
 */
export function pageEventSource(given, opts = {}) {
  if (given === null && opts.keepNull) return null;
  const base = given ?? (typeof globalThis.EventSource === "function" ? globalThis.EventSource : null);
  return makeSharedEventSource(base);
}

function buildShared(Base) {
  const shared = new Map(); // url -> { es, types: Map(type -> Set(fn)), refs }
  return class SharedEventSource {
    static isSharedEventSource = true;
    constructor(url, init) {
      this.url = String(url);
      this._mine = new Map(); // type -> Set(fn) added through this instance
      this._closed = false;
      let s = shared.get(this.url);
      if (!s) {
        s = { es: new Base(this.url, init), types: new Map(), refs: 0 };
        shared.set(this.url, s);
      }
      s.refs++;
      this._s = s;
    }
    get readyState() {
      return this._closed ? 2 : this._s.es.readyState;
    }
    addEventListener(type, fn) {
      if (this._closed || typeof fn !== "function") return;
      const s = this._s;
      let set = s.types.get(type);
      if (!set) {
        set = new Set();
        s.types.set(type, set);
        s.es.addEventListener(type, (ev) => {
          for (const f of [...set]) {
            try {
              f(ev);
            } catch {
              /* one listener must not stop the others */
            }
          }
        });
      }
      set.add(fn);
      if (!this._mine.has(type)) this._mine.set(type, new Set());
      this._mine.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this._s.types.get(type)?.delete(fn);
      this._mine.get(type)?.delete(fn);
    }
    close() {
      if (this._closed) return;
      this._closed = true;
      for (const [type, fns] of this._mine) for (const fn of fns) this._s.types.get(type)?.delete(fn);
      this._mine.clear();
      if (--this._s.refs <= 0) {
        this._s.es.close();
        if (shared.get(this.url) === this._s) shared.delete(this.url);
      }
    }
  };
}
