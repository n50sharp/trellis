// One real EventSource per URL, shared by every component on the page.
// A browser allows 6 HTTP/1.1 connections per host; the Operation page mounted six components that each opened
// /mission/api/stream, which used every connection and left the terminal POST (and every fetch after it) waiting.
// Components only call addEventListener(type, fn) and close(); this gives them exactly that.
export function makeSharedEventSource(Base) {
  if (typeof Base !== "function") return Base;
  const shared = new Map(); // url -> { es, types: Map(type -> Set(fn)), refs }
  return class SharedEventSource {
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
