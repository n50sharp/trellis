// A pretend realm of two Kheira pages and their skills folders (no network, no ssh): what the sharing bench is run against in its
// own tests (SHARE-5: the bench writes skill folders and stops/starts nodes the way it does live, so the fake keeps folders).
// It follows the rules of design 1.2-1.6 just enough for SH1-SH11 to be answerable: a folder with a learned skill is shared when
// the overlord and the other node are up, it arrives tested on its own (or "waiting for the app" when the tab is not open),
// the conflict rule, remove-everywhere with a tombstone, refusal of bad folders. It is NOT the product.
import { JSON_FENCE, learnedBlock } from "../live-skills.mjs";
import { SHARE_MAX_BYTES } from "../share-lib.mjs";

const learnedMd = (folder, data) => `---\nname: ${folder}\ndescription: fake\nlearned: true\n---\n\n${JSON_FENCE}\n${JSON.stringify(data)}\n\`\`\`\n`;
export const fakeSkill = ({ app, origin, name, kind = "read", test }) => ({
  v: 1, app: { name: app, origin }, name, start_url: `${origin}/`, steps: [{ kind: "click", target: { role: "button", name: "Go" } }],
  goal: { text: name, objective: name },
  tool: { via: "api", endpoint: "/api/data", steps: [{ tool: "/api/data", args: {}, kind }] },
  ...(test ? { test } : {}),
});
export const fakeFolder = (folder, data) => [{ path: "SKILL.md", content: learnedMd(folder, data) }];

export function createFakeRealm({ refuseBad = true, overlord = "ryzen", names = ["ryzen", "effibit01"], noLinks = false, empty = false, deaf = [] } = {}) {
  const tomb = new Set(); let seq = 0;
  const gev = { ryzen: "http://127.0.0.1:8081", effibit01: "http://127.0.0.1:8082" };
  const M = Object.fromEntries(names.map((n) => [n, {
    name: n, up: true, folders: new Map(), at: new Map(), hidden: new Set(), notes: {}, waiting: [], approvals: [], n: 0, ledger: [], exploreWill: [], noLinks,
    // the tabs already open: God's Eye View on both (at another address on each), Example Domain on effibit01 only
    panes: [{ pane_id: `${n}-1`, title: "God's Eye View", url: gev[n] ?? "http://127.0.0.1:8080" }, ...(n === "effibit01" ? [{ pane_id: `${n}-2`, title: "Example Domain", url: "https://example.com" }] : [])],
  }]));
  const put = (m, folder, files, at = ++seq) => { m.folders.set(folder, files); m.at.set(folder, at); };
  if (!empty) {
    const ok = { status: "working", at: "earlier" };
    const origin = (n, app) => (app === "God's Eye View" ? gev[n] : "https://example.com");
    for (const [n, app, name, kind] of [["ryzen", "God's Eye View", "Show cloud layer", "read"], ["effibit01", "God's Eye View", "Show flights", "read"], ["effibit01", "Example Domain", "Read heading", "read"], ["effibit01", "God's Eye View", "Clear layers", "change"]]) {
      if (!M[n]) continue;
      const folder = `learned-${app.toLowerCase().replace(/[^a-z]+/g, "-")}-${name.toLowerCase().replace(/ /g, "-")}`;
      put(M[n], folder, fakeFolder(folder, fakeSkill({ app, origin: origin(n, app), name, kind, test: kind === "read" ? ok : undefined })), 0);
    }
  }
  const base = (n) => `http://fake-${n}`;
  const uidOf = (d) => `uid-${d.goal?.objective ?? d.name}`;
  const dataOf = (files) => { const md = files.find((f) => f.path === "SKILL.md")?.content; return md ? learnedBlock(md)?.data ?? null : null; };
  const shaOf = (d) => JSON.stringify({ s: d.steps, t: d.tool, u: d.start_url?.replace(/^https?:\/\/[^/]+/, "") });
  const paneOf = (m, app) => m.panes.find((p) => p.title.toLowerCase().includes(String(app).toLowerCase()));
  const originOk = (url, origin) => { try { return new URL(url, origin).origin === origin; } catch { return false; } };

  /** Why the product's pack step would refuse this folder; null when it may travel. */
  const refusal = (files, d) => {
    const real = files.filter((f) => !f.link);
    if (real.length > 50) return "too many files";
    if (real.reduce((n, f) => n + f.content.length, 0) > SHARE_MAX_BYTES) return "too big";
    if (!d) return "not a learned skill";
    if (d.start_url && !originOk(d.start_url, d.app.origin)) return "the start page is off site";
    for (const s of d.steps) if (s.kind === "navigate" && !originOk(s.url, d.app.origin)) return "a step goes to another site";
    return null;
  };

  const rowOf = (m, folder) => {
    const d = dataOf(m.folders.get(folder));
    if (!d) return null;
    const files = m.folders.get(folder).filter((f) => !f.link).map((f) => ({ path: f.path }));
    return { id: folder, uid: uidOf(d), name: d.name, title: `${d.app.name}: ${d.name}`, app: d.app, steps: d.steps.length, test: d.test ?? { status: "untested" }, made_on: d.made_on ?? m.name, share_note: m.notes[uidOf(d)], files, change: d.tool?.steps?.some((s) => s.kind === "change") };
  };
  const rows = (m) => [...m.folders.keys()].filter((f) => /^learned-/.test(f)).map((f) => rowOf(m, f)).filter(Boolean);

  const install = (from, to, folder) => {
    const files = from.folders.get(folder); const d = dataOf(files);
    const err = refuseBad ? refusal(files, d) : null;
    if (err) { from.ledger.push({ kind: "skill_share_refused", folder, why: err }); return; }
    const uid = uidOf(d);
    if (deaf.includes(to.name)) return; // this machine takes nothing in
    if (tomb.has(uid) || to.hidden.has(uid)) return;
    const sha = shaOf(d);
    const have = rows(to).find((r) => r.uid === uid);
    if (have && shaOf(dataOf(to.folders.get(have.id))) === sha) return;
    if (have && to.at.get(have.id) >= from.at.get(folder)) return; // the other copy is newer or the same
    const pane = paneOf(to, d.app.name);
    if (!pane) { if (!to.waiting.some((w) => w.skill === folder)) to.waiting.push({ skill: folder, title: `${d.app.name}: ${d.name}`, reason: "waiting for the app on this machine", made_on: from.name }); return; }
    to.waiting = to.waiting.filter((w) => w.skill !== folder);
    const change = d.tool?.steps?.some((s) => s.kind === "change");
    const failing = /-missing/.test(JSON.stringify(d.tool) + JSON.stringify(d.steps));
    const test = change ? { status: "untested" } : failing ? { status: "not_working", reason: "the route is not there" } : { status: "working", at: "now" };
    if (have && have.test.status === "working" && test.status !== "working") { to.notes[uid] = `kept the local version, the shared one failed here: ${test.reason}`; return; }
    if (have) to.folders.delete(have.id);
    delete to.notes[uid];
    const next = { ...d, app: { ...d.app, origin: pane.url }, start_url: `${pane.url}/`, made_on: from.name, test };
    put(to, folder, [...fakeFolder(folder, next), ...(test.status === "working" ? [{ path: `references/test-${to.name}.json`, content: "{}" }] : [])], from.at.get(folder));
  };

  const sync = () => {
    for (const t of tomb) for (const m of Object.values(M)) for (const r of rows(m)) if (r.uid === t) { m.folders.delete(r.id); m.waiting = m.waiting.filter((w) => w.skill !== r.id); }
    if (!M[overlord]?.up) return;
    for (const from of Object.values(M)) for (const to of Object.values(M)) {
      if (from === to || !from.up || !to.up) continue;
      for (const folder of [...from.folders.keys()].filter((f) => /^learned-/.test(f))) install(from, to, folder);
    }
  };

  const json = (code, body) => new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json" } });
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url); const m = M[u.hostname.replace("fake-", "")];
    if (!m || !m.up) throw new Error("connect ECONNREFUSED");
    const method = init.method ?? "GET"; const body = init.body ? JSON.parse(init.body) : {};
    const p = u.pathname;
    sync();
    if (p === "/mission/api/learn/skills" && method === "GET") return json(200, { skills: rows(m), waiting: m.waiting });
    if (p === "/mission/api/minion/panes") return json(200, { panes: m.panes });
    const one = p.match(/^\/mission\/api\/learn\/skills\/([^/]+)(\/replay)?$/);
    if (one) {
      const id = decodeURIComponent(one[1]); const row = rows(m).find((s) => s.id === id);
      if (one[2] && method === "POST") {
        if (!row) return json(404, { error: "no such skill" });
        if (row.change) {
          const a = { request_id: `run:${++m.n}`, state: "pending" }; m.approvals.push(a);
          const decided = await new Promise((r) => { a.decide = r; });
          return json(200, { status: decided === "approve" ? "done" : "needs_input", message: "" });
        }
        const d = dataOf(m.folders.get(id));
        m.folders.set(id, [...fakeFolder(id, { ...d, test: { status: "working", at: "now" } }), { path: `references/test-${m.name}.json`, content: "{}" }]);
        return json(200, { status: "done", message: "" });
      }
      if (method === "GET") return row ? json(200, { skill: row }) : json(404, {});
      if (method === "DELETE") {
        if (!row) return json(404, {});
        m.folders.delete(id); m.waiting = m.waiting.filter((w) => w.skill !== id);
        if (u.searchParams.get("scope") !== "here") tomb.add(row.uid); else m.hidden.add(row.uid);
        return json(200, { ok: true, scope: u.searchParams.get("scope") ?? "all" });
      }
    }
    if (p === "/mission/api/assist" && method === "GET") return json(200, { messages: m.approvals.map((a) => ({ approval: { request_id: a.request_id, state: a.state } })) });
    if (p === "/mission/api/assist" && method === "POST") { for (const x of m.exploreWill.splice(0)) put(m, x.folder, x.files); return json(200, { ok: true }); }
    if (p === "/mission/api/assist/approval") { const a = m.approvals.find((x) => x.request_id === body.request_id); if (!a) return json(404, {}); a.state = body.decision === "approve" ? "approved" : "denied"; a.decide(body.decision); return json(200, { state: a.state }); }
    return json(404, { error: "no such route" });
  };

  /** What the bench does over ssh, kept in memory. */
  const driver = {
    listFolders: async (c) => [...M[c.name].folders.keys()],
    readFolder: async (c, name) => { const f = M[c.name].folders.get(name); return f ? f.filter((x) => !x.link).map(({ path, content }) => ({ path, content })) : null; },
    writeFolder: async (c, name, files) => {
      const m = M[c.name];
      const skipped = m.noLinks ? files.filter((f) => f.link).map((f) => ({ path: f.path, why: "A required privilege is not held by the client" })) : [];
      put(m, name, m.noLinks ? files.filter((f) => !f.link) : files);
      return { skipped };
    },
    removeFolder: async (c, name) => { M[c.name].folders.delete(name); },
    stop: async (c) => { M[c.name].up = false; },
    start: async (c) => { M[c.name].up = true; },
  };
  return { M, fetchImpl, driver, base, tomb };
}

/** A clock that only moves when the bench waits, so a 3-minute poll takes no real time. */
export function fakeClock() {
  let t = 1_000_000;
  return { now: () => t, wait: async (ms) => { t += ms; } };
}
