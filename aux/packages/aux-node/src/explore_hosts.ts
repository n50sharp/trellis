// R152 (second half; Ryzen 7 Dec, God's Eye View): while exploring, the page's own data calls to OTHER sites (a terrain feed, a geocoder) used to
// ask the owner one more card per host, after the one explore card. The owner has complained about repeated cards before.
// Now the one explore card covers the public data the app itself loads (its text says so: wire_learn.ts exploreApprovalText), because
//   - only the page's own fetch/xhr JSON reads reach this approver (pane/src/driver/netcapture.ts: GET/HEAD, JSON, same page), never anything
//     Kheira sends itself;
//   - the capture still removes secrets, still keeps only what the egress allow-list of the run (approvedOrigins) names, and the hosts are
//     remembered per app (below) so the next run starts with them.
// A card is still asked for what that approval does not cover: a host that is not a public address (this machine, a private network, a
// single-word name), and anything that would send or change data (any method but GET / HEAD).

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface HostInfo {
  host: string;
  origin: string;
  url: string;
  method: string;
}

export interface HostApproverDeps {
  appName: string;
  /** Asks the owner one card; true = yes. */
  ask: (what: string) => Promise<boolean>;
  /** Has the owner (or an earlier run) already allowed this host for this app? */
  remembered: (host: string) => boolean;
  /** A read host was allowed: remember it for the app. */
  remember: (host: string) => void;
  /** A read origin was allowed: the run's egress allow-list (approvedOrigins) takes it. */
  onAllowed: (origin: string) => void;
  /**
   * Every address the name points to (undefined: it could not be looked up). A public-looking name is allowed without a card only when none of
   * them is private, loopback or link-local (split-horizon names such as grafana.corp.example.com or 192.168.1.10.nip.io look public). Absent:
   * the name alone decides (unit tests); the node wiring always gives it.
   */
  resolve?: (host: string) => Promise<string[] | undefined>;
}

/** Is this a name or address anyone on the internet can reach (so reading it is reading public data)? */
export function isPublicHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (h === "" || h === "localhost" || h.endsWith(".localhost")) return false;
  if (h.includes(":")) {
    // IPv6 literal: loopback, unspecified, unique-local, link-local, IPv4-mapped are not public
    return !(h === "::1" || h === "::" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith("::ffff:"));
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    return true;
  }
  if (!h.includes(".")) return false; // a single-word name is a machine on a private network
  return !/(^|\.)(local|localdomain|internal|intranet|lan|home|corp|private|home\.arpa|in-addr\.arpa|ip6\.arpa)$/.test(h);
}

const isAddress = (host: string): boolean => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");

let resolver: ((host: string) => Promise<string[] | undefined>) | null = null;
/** Tests only: where names point, instead of real DNS (null puts DNS back). */
export function setHostResolver(fn: ((host: string) => Promise<string[] | undefined>) | null): void {
  resolver = fn;
}

/** The addresses a name points to (all of them), or undefined when it cannot be looked up. Real DNS unless a test set a resolver. */
export async function lookupAddresses(host: string): Promise<string[] | undefined> {
  if (resolver) return resolver(host);
  try {
    const { lookup } = await import("node:dns/promises");
    return (await lookup(host.replace(/^\[|\]$/g, ""), { all: true })).map((a) => a.address);
  } catch {
    return undefined;
  }
}

/**
 * The approver NetCapture asks for a call to another site. Public reads are allowed without a card; the rest asks. The answer for a host is
 * kept for the run (one card per host at most).
 */
export function createHostApprover(d: HostApproverDeps): (info: HostInfo) => Promise<boolean> {
  const decided = new Map<string, Promise<boolean>>();
  return (info) => {
    const host = info.host.toLowerCase();
    const method = info.method.toUpperCase();
    const read = method === "GET" || method === "HEAD";
    const key = `${read ? "r" : "w"}:${host}`;
    const hit = decided.get(key);
    if (hit) return hit;
    const p = (async (): Promise<boolean> => {
      if (!read) {
        // sends or changes something on that site: never covered by the explore card, never remembered, never an allowed read origin
        return d.ask(`Allow ${d.appName} to send or change data on ${info.host} while exploring? Exploring does not do this by itself, so only say yes if you expect it.`);
      }
      let why: string | undefined;
      if (!d.remembered(host)) {
        if (!isPublicHost(host)) why = "It is not a public address (this machine or a private network).";
        else if (d.resolve && !isAddress(host)) {
          const found = await d.resolve(host).catch(() => undefined);
          if (!found || found.length === 0) why = "I could not look up where its name points.";
          else if (found.some((a) => !isPublicHost(a))) why = "Its name points to a private address (this machine or a private network), not a public one.";
        }
      }
      if (why === undefined) {
        if (!d.remembered(host)) d.remember(host);
        d.onAllowed(info.origin);
        return true;
      }
      const yes = await d.ask(`Allow reading data from ${info.host} while exploring ${d.appName}? ${why}`);
      if (yes) {
        d.remember(host);
        d.onAllowed(info.origin);
      }
      return yes;
    })();
    decided.set(key, p);
    return p;
  };
}

// ---- the hosts remembered per app --------------------------------------------------------------------------------------------------------

/** The file that holds the read hosts allowed for one app (by its origin): <dir>/<hash of the origin>.json. */
export function hostMemoryFile(dir: string, appOrigin: string): string {
  return path.join(dir, `${createHash("sha256").update(appOrigin).digest("hex").slice(0, 16)}.json`);
}

export function readHostMemory(dir: string, appOrigin: string): Set<string> {
  try {
    const v = JSON.parse(fs.readFileSync(hostMemoryFile(dir, appOrigin), "utf8")) as { origin?: unknown; hosts?: unknown };
    if (v.origin === appOrigin && Array.isArray(v.hosts)) return new Set(v.hosts.filter((x): x is string => typeof x === "string"));
  } catch {
    // none yet, or unreadable: nothing is remembered
  }
  return new Set();
}

export function addHostMemory(dir: string, appOrigin: string, host: string): void {
  try {
    const hosts = readHostMemory(dir, appOrigin);
    if (hosts.has(host)) return;
    hosts.add(host);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(hostMemoryFile(dir, appOrigin), JSON.stringify({ origin: appOrigin, hosts: [...hosts].sort() }, null, 1), { mode: 0o600 });
  } catch {
    // best effort: the worst case is one card again next run
  }
}
