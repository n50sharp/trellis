// D108j (Kheira v1.0.7; CHANGELOG row D108): exploring puts back EVERY setting the site saved in the browser, not only the whole-app ones it
// changes on purpose (D108e): opening a panel or switching a layer writes saved state too. A copy of the site's local storage, session storage
// and cookies is taken before anything is pressed and written back afterwards: added keys are removed, changed and removed ones get their old
// value. Ported from the exploring score bench's browser code (D108e: readSiteStorage / writeSiteStorage / storageChanges), which did this for the
// bench's own browser. Unlike the bench it never clears, writes only on this site's own pages and cookies, and loads the page again so what the
// app still holds in memory cannot be written over what was put back. Hermes and pi have nothing that copies a site's saved state.
// The copy holds the owner's sign-in values: it stays in memory, is never written to disk and never logged.

/** A page session of the pane (the browser's own protocol). */
export interface SiteStatePage {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

export interface SiteCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: string;
  expires?: number;
  partitionKey?: unknown;
}

export interface SiteStateKeeper {
  /** Takes the copy. Only the first call that finds the app reads, so a later one can never copy what exploring already changed; a call that found no copy (the pane was not on the app yet) may be repeated. False: there is no copy. */
  keep(): Promise<boolean>;
  /** D110a: no copy is taken after this (exploring has started pressing): what the page holds now is no longer the owner's. A copy already taken stays. */
  seal(): void;
  /** Puts the copy back and loads the page again. False: there is no copy, or the saved state is not exactly as it was. Never throws. */
  putBack(): Promise<boolean>;
}

type Pairs = Array<[string, string]>;
interface SiteState {
  local: Pairs;
  session: Pairs;
  cookies: SiteCookie[];
}

const readScript = (origin: string): string => `(() => {
  if (location.origin !== ${JSON.stringify(origin)}) return null;
  const all = (a) => Array.from({ length: a.length }, (_, i) => a.key(i)).map((k) => [k, a.getItem(k)]);
  return JSON.stringify({ local: all(localStorage), session: all(sessionStorage) });
})()`;

// pairs, not an object: a saved key may be called "__proto__"
const writeScript = (origin: string, s: SiteState): string => `(() => {
  if (window !== window.top || location.origin !== ${JSON.stringify(origin)}) return false;
  const put = (a, pairs) => {
    const want = new Map(pairs);
    for (const k of Array.from({ length: a.length }, (_, i) => a.key(i))) if (!want.has(k)) a.removeItem(k);
    for (const [k, v] of want) if (a.getItem(k) !== v) a.setItem(k, v);
  };
  put(localStorage, ${JSON.stringify(s.local)});
  put(sessionStorage, ${JSON.stringify(s.session)});
  return true;
})()`;

const evaluate = async (page: SiteStatePage, expression: string): Promise<unknown> => {
  const r = (await page.send("Runtime.evaluate", { expression, returnByValue: true })) as { result?: { value?: unknown }; exceptionDetails?: unknown } | undefined;
  if (r?.exceptionDetails) throw new Error("the page could not run it");
  return r?.result?.value;
};

/** The cookies of this site's own host. A parent domain's cookies are shared with other sites, so they are left alone. */
async function siteCookies(page: SiteStatePage, origin: string): Promise<SiteCookie[]> {
  const host = new URL(origin).hostname;
  const r = (await page.send("Network.getAllCookies", {})) as { cookies?: SiteCookie[] } | undefined;
  if (!Array.isArray(r?.cookies)) throw new Error("the cookies could not be read");
  return r.cookies.filter((c) => c.domain === host || c.domain === `.${host}`);
}

async function read(page: SiteStatePage, origin: string): Promise<SiteState | undefined> {
  const text = await evaluate(page, readScript(origin));
  if (typeof text !== "string") return undefined;
  const box = JSON.parse(text) as { local?: Pairs; session?: Pairs };
  if (!Array.isArray(box.local) || !Array.isArray(box.session)) return undefined;
  return { local: box.local, session: box.session, cookies: await siteCookies(page, origin) };
}

const cookieKey = (c: SiteCookie): string => JSON.stringify([c.name, c.domain, c.path, c.partitionKey ?? ""]);

async function putCookies(page: SiteStatePage, origin: string, want: readonly SiteCookie[]): Promise<void> {
  const now = await siteCookies(page, origin);
  const wanted = new Set(want.map(cookieKey));
  const part = (c: SiteCookie) => (c.partitionKey !== undefined ? { partitionKey: c.partitionKey } : {});
  for (const c of now) if (!wanted.has(cookieKey(c))) await page.send("Network.deleteCookies", { name: c.name, domain: c.domain, path: c.path, ...part(c) });
  const have = new Map(now.map((c) => [cookieKey(c), c.value]));
  for (const c of want) {
    if (have.get(cookieKey(c)) === c.value) continue;
    await page.send("Network.setCookie", { name: c.name, value: c.value, domain: c.domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly, ...(c.sameSite ? { sameSite: c.sameSite } : {}), ...(c.expires !== undefined && c.expires > 0 ? { expires: c.expires } : {}), ...part(c) });
  }
}

/** Are two copies the same keys with the same values (order does not matter)? */
function same(a: SiteState, b: SiteState): boolean {
  const flat = (s: SiteState): string => JSON.stringify([s.local, s.session, s.cookies.map((c): [string, string] => [cookieKey(c), c.value])].map((l) => l.map((p) => JSON.stringify(p)).sort()));
  return flat(a) === flat(b);
}

export interface SiteStateKeeperOptions {
  sleep?: (ms: number) => Promise<void>;
}

const LOAD_POLL_MS = 200;
const LOAD_POLLS = 100;

async function restore(page: SiteStatePage, origin: string, copy: SiteState, sleep: (ms: number) => Promise<void>): Promise<boolean> {
  const write = writeScript(origin, copy);
  const here = await evaluate(page, "location.origin").catch(() => undefined);
  await putCookies(page, origin, copy.cookies);
  // Written before the page's own scripts on the next load: the old page may save what it holds in memory while it is being left.
  await page.send("Page.enable").catch(() => undefined);
  const added = (await page.send("Page.addScriptToEvaluateOnNewDocument", { source: write })) as { identifier?: string } | undefined;
  try {
    await evaluate(page, "window.__kheiraBeforeReload = true").catch(() => undefined);
    if (here === origin) await page.send("Page.reload", {});
    else await page.send("Page.navigate", { url: `${origin}/` });
    for (let i = 0; i < LOAD_POLLS; i++) {
      const loaded = await evaluate(page, 'window.__kheiraBeforeReload !== true && document.readyState === "complete"').catch(() => false);
      if (loaded === true) break;
      await sleep(LOAD_POLL_MS);
    }
  } finally {
    // it must not stay: it would undo the owner's own later changes on every load
    if (added?.identifier !== undefined) await page.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: added.identifier });
  }
  // what the app wrote while it loaded
  await evaluate(page, write);
  await putCookies(page, origin, copy.cookies);
  const now = await read(page, origin);
  return now !== undefined && same(now, copy);
}

/** Keeps and puts back what one site saved in the pane's browser. `page` is looked up on every call (the pane may be closed). */
export function siteStateKeeper(page: () => SiteStatePage | undefined, appOrigin: string, o: SiteStateKeeperOptions = {}): SiteStateKeeper {
  const origin = new URL(appOrigin).origin;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let copy: Promise<SiteState | undefined> | undefined;
  let sealed = false;
  let last: Promise<unknown> = Promise.resolve();
  const take = (): Promise<SiteState | undefined> => {
    if (sealed && !copy) return Promise.resolve(undefined);
    copy ??= (async () => {
      const p = page();
      return p ? read(p, origin) : undefined;
    })().catch(() => undefined);
    // D110a: a look that found no copy (the pane was not on the app yet) is not kept as "done": the next keep() tries again. A copy that WAS
    // taken stays the only one, so a later keep() never copies what exploring already changed.
    const mine = copy;
    void mine.then((v) => {
      if (v === undefined && copy === mine) copy = undefined;
    });
    return mine;
  };
  return {
    keep: async () => (await take()) !== undefined,
    seal: () => {
      sealed = true;
    },
    putBack() {
      // one at a time: the end of exploring and the end of the session can ask together
      const run = last.then(async () => {
        const p = page();
        const c = copy ? await copy : undefined;
        return p && c ? restore(p, origin, c, sleep) : false;
      }).catch(() => false);
      last = run;
      return run;
    },
  };
}
