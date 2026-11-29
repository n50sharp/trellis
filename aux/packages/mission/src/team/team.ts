// Team service (spec 015 design decision 5, scenario 3; tasks.md 'HTTP shapes' GET/PUT /mission/api/team).
// Members are machines with a stable agent number; state comes only from the labelled invites
// (label = member_id, newest wins) and the node. No invite token or install line is stored or returned.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export type MemberState = "not_sent" | "request_sent" | "expired" | "pending" | "joined";

export interface TeamMember {
  member_id: string;
  name: string;
  agent_no: number;
  state: MemberState;
  node_id?: string;
  expires_at?: string;
  page_url?: string;
}

export interface TeamOverlord {
  name: string;
  node_id?: string;
  page_url?: string;
}

export interface TeamState {
  size: number;
  members: TeamMember[];
  overlord?: TeamOverlord;
}

export interface TeamDeps {
  stateDir?: string;
  /** fleet.invites through the core port */
  invites: () => Promise<unknown>;
  /** fleet.status through the core port */
  fleetStatus: () => Promise<unknown>;
  now?: () => number;
}

export interface Team {
  list(): Promise<TeamState>;
  save(input: { members: Array<{ member_id?: string; name: string; node_id?: string }> }): Promise<TeamState>;
}

interface Stored {
  member_id: string;
  name: string;
  agent_no: number;
  /** a machine that joined before the Team page existed (no labelled invite): the member is that node */
  adopted_node_id?: string;
}
interface File {
  next_no: number;
  members: Stored[];
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

export function createTeam(deps: TeamDeps): Team {
  const now = deps.now ?? Date.now;
  const file = deps.stateDir ? path.join(deps.stateDir, "team.json") : undefined;
  let mem: File = { next_no: 1, members: [] };

  function load(): File {
    if (!file) return mem;
    try {
      const f = JSON.parse(fs.readFileSync(file, "utf8")) as File;
      if (Array.isArray(f.members)) return { next_no: Number(f.next_no) || f.members.length + 1, members: f.members };
    } catch {
      /* no file yet */
    }
    return { next_no: 1, members: [] };
  }
  function store(f: File): void {
    mem = f;
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(f, null, 2));
    fs.renameSync(tmp, file);
  }

  async function states(members: Stored[]): Promise<{ members: TeamMember[]; overlord?: TeamOverlord }> {
    const [inv, st] = await Promise.all([deps.invites(), deps.fleetStatus()]);
    const invites = (Array.isArray(rec(inv).invites) ? (rec(inv).invites as unknown[]) : []).map(rec);
    // newest first, whatever order core sent
    invites.sort((a, b) => Date.parse(str(b.created_at) ?? "") - Date.parse(str(a.created_at) ?? "") || 0);
    const nodes = new Map<string, string>();
    const pageUrls = new Map<string, string>();
    for (const n of Array.isArray(rec(st).nodes) ? (rec(st).nodes as unknown[]) : []) {
      const r = rec(n);
      const id = str(r.node_id);
      if (!id) continue;
      nodes.set(id, str(r.state) ?? "");
      const pu = str(r.page_url);
      if (pu) pageUrls.set(id, pu);
    }
    const mapped = members.map((m) => {
      const { adopted_node_id: adopted, ...rest } = m;
      const out: TeamMember = { ...rest, state: "not_sent" };
      if (adopted && nodes.has(adopted)) {
        out.node_id = adopted;
        out.state = nodes.get(adopted) === "active" ? "joined" : "pending";
        const pu = pageUrls.get(adopted);
        if (pu) out.page_url = pu;
        return out;
      }
      const iv = invites.find((i) => i.label === m.member_id);
      if (!iv) return out;
      const node_id = str(iv.node_id);
      const expires = str(iv.expires_at);
      const s = str(iv.state);
      if (s === "used") {
        const ns = (node_id && nodes.get(node_id)) || str(iv.node_state) || "";
        out.state = ns === "active" ? "joined" : "pending";
        if (node_id) {
          out.node_id = node_id;
          const pu = pageUrls.get(node_id);
          if (pu) out.page_url = pu;
        }
      } else if (s === "expired" || (s === "valid" && expires && Date.parse(expires) <= now())) {
        out.state = "expired";
        if (expires) out.expires_at = expires;
      } else {
        out.state = "request_sent";
        if (expires) out.expires_at = expires;
      }
      return out;
    });
    const stRec = rec(st);
    const overlordPageUrl = str(stRec.overlord_page_url) ?? str(stRec.page_url);
    const overlordId = str(stRec.node_id);
    const overlordName = str(stRec.host) ?? "Overlord";
    const overlord: TeamOverlord | undefined = overlordPageUrl
      ? { name: overlordName, ...(overlordId ? { node_id: overlordId } : {}), page_url: overlordPageUrl }
      : undefined;
    return { members: mapped, ...(overlord ? { overlord } : {}) };
  }

  async function list(): Promise<TeamState> {
    const res = await states(load().members);
    return { size: res.members.length, members: res.members, ...(res.overlord ? { overlord: res.overlord } : {}) };
  }

  async function save(input: { members: Array<{ member_id?: string; name: string; node_id?: string }> }): Promise<TeamState> {
    if (!input || !Array.isArray(input.members)) throw fail("E_BAD_REQUEST", "members must be a list");
    const cur = load();
    const byId = new Map(cur.members.map((m) => [m.member_id, m]));
    let next = cur.next_no;
    const out: Stored[] = [];
    for (const m of input.members) {
      const name = typeof m?.name === "string" ? m.name.trim() : "";
      if (!name) throw fail("E_BAD_REQUEST", "every member needs a name");
      const old = m.member_id ? byId.get(m.member_id) : undefined;
      if (old) out.push({ ...old, name });
      else {
        const adopted = typeof (m as { node_id?: unknown }).node_id === "string" && /^n_[a-z0-9]{10,}$/.test((m as { node_id: string }).node_id) ? (m as { node_id: string }).node_id : undefined;
        out.push({ member_id: m.member_id || `m_${crypto.randomBytes(5).toString("hex")}`, name, agent_no: next++, ...(adopted ? { adopted_node_id: adopted } : {}) });
      }
    }
    const keep = new Set(out.map((m) => m.member_id));
    const removed = cur.members.filter((m) => !keep.has(m.member_id));
    if (removed.length) {
      const st = await states(removed);
      const stuck = st.members.find((m) => m.state === "pending" || m.state === "joined");
      if (stuck) throw fail("E_CONFLICT", `${stuck.name} (Agent #${stuck.agent_no}) has already joined or is waiting for your OK, so it cannot be removed here`);
    }
    store({ next_no: next, members: out });
    return list();
  }

  return { list, save };
}
