// A pretend realm of two Kheira pages (no network): what the sharing bench is run against in its own tests.
// It follows the rules of design 1.2-1.6 just enough for SH1-SH11 to be answerable: arrival copies, the owner's "works here",
// the conflict rule, remove-everywhere with a tombstone, pause, refusal of bad packages. It is NOT the product.
import { SHARE_MAX_BYTES } from "../share-lib.mjs";

export function createFakeRealm({ hooks = true, refuseBad = true, names = ["ryzen", "effibit01"] } = {}) {
  const tomb = new Set(); let seq = 0;
  const M = Object.fromEntries(names.map((n) => [n, { name: n, skills: [], waiting: [], ledger: [], open: true, port: 42023, paused: false, notes: 0, approvals: [], n: 0 }]));
  const base = (n) => `http://fake-${n}`;
  const uidOf = (b) => `uid-${b.objective}`;
  const failing = (b) => /missing/.test(JSON.stringify(b.tool));

  const addRow = (m, row) => {
    const same = m.skills.find((s) => s.uid === row.uid);
    if (same) {
      if (same.test.status === "working" && row.test.status !== "working") { same.share_note = `kept the local version, the shared one failed here: ${row.test.reason ?? "it did not work"}`; return; }
      m.skills.splice(m.skills.indexOf(same), 1);
    }
    m.skills.push(row);
  };
  const sync = () => {
    for (const t of tomb) for (const m of Object.values(M)) { m.skills = m.skills.filter((s) => s.uid !== t); m.waiting = m.waiting.filter((w) => w.uid !== t); }
    for (const from of Object.values(M)) for (const to of Object.values(M)) {
      if (from === to || from.paused || to.paused) continue;
      for (const s of from.skills) {
        if (tomb.has(s.uid) || to.skills.some((x) => x.uid === s.uid && (x.content === s.content || x.at >= s.at))) continue;
        if (!to.open) { if (!to.waiting.some((w) => w.uid === s.uid)) to.waiting.push({ uid: s.uid, name: s.name, title: s.title, reason: "waiting for the app on this machine", made_on: s.made_on }); continue; }
        const status = s.kind === "change" ? "untested" : s.failing ? "not_working" : "working";
        addRow(to, { ...s, id: s.id, test: { status, ...(status === "not_working" ? { reason: "the route is not there" } : {}) }, app: { origin: `http://127.0.0.1:${to.port}` }, files: status === "working" ? [{ path: `references/test-${to.name}.json` }] : [] });
      }
    }
  };
  const json = (code, body) => new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json" } });
  const isBad = (p) => {
    const files = p.files ?? [];
    if (files.length > 50) return "too many files";
    if (JSON.stringify(p).length > SHARE_MAX_BYTES) return "too big";
    for (const f of files) {
      if (f.link) return "symlink";
      if (/^\/|\.\./.test(f.path)) return "path";
      if (f.path.startsWith("ops/")) { let u = ""; try { u = JSON.parse(f.content).request?.url ?? ""; } catch { /* fine */ } if (u && !u.startsWith("{app_key}/")) return "off-site"; }
    }
    return null;
  };

  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url); const name = u.hostname.replace("fake-", ""); const m = M[name];
    const method = init.method ?? "GET"; const body = init.body ? JSON.parse(init.body) : {};
    const p = u.pathname;
    sync();
    if (p === "/mission/api/learn/skills" && method === "GET") return json(200, { skills: m.skills, waiting: m.waiting });
    const one = p.match(/^\/mission\/api\/learn\/skills\/([^/]+)(\/replay)?$/);
    if (one) {
      const row = m.skills.find((s) => s.id === decodeURIComponent(one[1]));
      if (one[2] && method === "POST") {
        if (!row) return json(404, { error: "no such skill" });
        if (row.kind === "change") {
          const a = { request_id: `run:${++m.n}`, state: "pending" }; m.approvals.push(a);
          const decided = await new Promise((r) => { a.decide = r; });
          if (decided === "approve") m.notes++;
          return json(200, { status: decided === "approve" ? "done" : "needs_input", message: "" });
        }
        row.test = { status: "working", at: "now" }; return json(200, { status: "done", message: "" });
      }
      if (method === "GET") return row ? json(200, { skill: row }) : json(404, {});
      if (method === "DELETE") {
        const i = m.skills.findIndex((s) => s.id === decodeURIComponent(one[1]));
        if (i < 0) return json(404, {});
        const [gone] = m.skills.splice(i, 1);
        if (u.searchParams.get("scope") !== "here") tomb.add(gone.uid);
        return json(200, { ok: true, scope: u.searchParams.get("scope") ?? "all" });
      }
    }
    if (p === "/mission/api/assist") return json(200, { messages: m.approvals.map((a) => ({ approval: { request_id: a.request_id, state: a.state } })) });
    if (p === "/mission/api/assist/approval") { const a = m.approvals.find((x) => x.request_id === body.request_id); if (!a) return json(404, {}); a.state = body.decision === "approve" ? "approved" : "denied"; a.decide(body.decision); return json(200, { state: a.state }); }
    if (!hooks || !p.startsWith("/mission/api/learn/share-test/")) return json(404, { error: "no such route" });
    const hook = p.split("/").pop();
    if (hook === "save" && method === "POST") {
      m.n++;
      const row = { id: `learned-fixture-${body.name.toLowerCase().replace(/\W+/g, "-")}`, uid: uidOf(body), name: body.name, title: `${body.app_name}: ${body.name}`, kind: body.tool.steps[0].kind, failing: failing(body), content: JSON.stringify(body.tool), at: ++seq, made_on: m.name, made_by: body.made_by, app: { origin: `http://127.0.0.1:${m.port}` }, test: { status: body.tool.steps[0].kind === "change" ? "untested" : failing(body) ? "not_working" : "working" } };
      m.skills = m.skills.filter((x) => x.uid !== row.uid); m.skills.push(row); return json(200, { ok: true, skill: row.id });
    }
    if (hook === "app") { if (body.op === "count") return json(200, { count: m.notes }); if (body.open !== undefined) m.open = body.open; if (body.port) m.port = body.port; return json(200, { ok: true }); }
    if (hook === "pause") { m.paused = !!body.on; return json(200, { ok: true }); }
    if (hook === "restart") return json(200, { ok: true });
    if (hook === "ledger") return json(200, { rows: m.ledger });
    if (hook === "inject") {
      const why = refuseBad ? isBad(body.package) : null;
      if (why) { m.ledger.push({ kind: "skill_share_refused", uid: body.package.uid, why }); return json(422, { ok: false, refused: true, why }); }
      m.skills.push({ id: body.package.skill, uid: body.package.uid, name: body.package.skill, content: "x", test: { status: "untested" }, made_on: "bench" });
      return json(200, { ok: true });
    }
    return json(404, {});
  };
  return { M, fetchImpl, base };
}

/** A clock that only moves when the bench waits, so a 3-minute poll takes no real time. */
export function fakeClock() {
  let t = 1_000_000;
  return { now: () => t, wait: async (ms) => { t += ms; } };
}
