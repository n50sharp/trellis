// The fleet's machines as the owner names them (moved out of assist.ts, v1.2.0 N23): the friendly name shown for a node,
// the machine a typed name means, and the machines a message names.

/** A node key such as n_zdccf6cctgfx3lto5fz4dih5q is never shown to the owner as a name. */
export const RAW_NODE_ID = /^n_[a-z0-9]{8,}$/i;
export const UNNAMED_MACHINE = "Machine (unnamed)";
export function friendlyMachineName(name: string | undefined, node?: string): string {
  const n = (name ?? "").trim();
  if (n && !RAW_NODE_ID.test(n)) return n;
  if (node && !RAW_NODE_ID.test(node)) return node; // a hostname-style node key reads fine as a name
  return UNNAMED_MACHINE;
}

export interface TalkMachine {
  node: string;
  /** Plain machine name (default: the node id). */
  name?: string;
  /** The machine's host name, when known ("effibit01" matches the member "effibit01 (Windows)" too). */
  host?: string;
  online: boolean;
  job?: string;
  /** The agent profile name that answers on this machine, when known. */
  agent_name?: string;
}

const plainName = (v: string): string => v.replace(/\s*[([][^)\]]*[)\]]\s*$/, "").trim().toLowerCase();

/** The machine the owner meant: the node id, the member name, the name without its bracket part, or the host name, case-insensitive. */
export function findMachine<T extends TalkMachine>(machines: readonly T[], wanted: string): T | undefined {
  const w = wanted.trim().toLowerCase();
  if (!w) return undefined;
  const wp = plainName(wanted);
  const keys = (m: T): string[] => [m.node, m.name ?? "", m.host ?? "", plainName(m.name ?? ""), plainName(m.host ?? "")].map((x) => x.trim().toLowerCase()).filter(Boolean);
  return machines.find((m) => keys(m).includes(w)) ?? machines.find((m) => keys(m).includes(wp));
}

/** The machines whose agent the text names: "@name", "ask <name> agent", "<name> agent" (names: node, member name, host name). */
export function namedMachines<T extends TalkMachine>(text: string, machines: readonly T[]): T[] {
  const out: T[] = [];
  const add = (w: string) => {
    const m = findMachine(machines, w.replace(/['’]s$/i, ""));
    if (m && !out.includes(m)) out.push(m);
  };
  for (const r of [/@([\w.-]+)/g, /\bask\s+([\w.-]+)/gi, /\b([\w.-]+)\s+agent\b/gi, /\bsend\s+to\s+([\w.-]+)/gi]) for (const m of text.matchAll(r)) add(m[1]!);
  return out;
}
