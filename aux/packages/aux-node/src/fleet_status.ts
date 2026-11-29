// Minion page_url announcement and overlord fleet.status enrichment (R52+R53).
// Minions send their Tailscale page_url to the overlord using existing M2O kind `terminal.out`
// (schema payloads/terminal.out.json allows extra fields); the overlord records it per node_id
// and attaches it to fleet.status nodes so the Team page can link to each machine's Trellis page.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { MissionsCorePort } from "./missions.ts";

const PAGE_URL_KINDS = new Set(["hello", "terminal.out"]);
const PERSIST_FILE = "minion-page-urls.json";

export function isValidPageUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

export interface AnnounceOptions {
  url: string;
  call: (method: string, params?: unknown) => Promise<unknown>;
  onError?: (err: unknown) => void;
  retryMs?: number;
  refreshMs?: number;
}

export async function announceMinionPageUrl(opts: AnnounceOptions): Promise<{ close(): void }> {
  if (!isValidPageUrl(opts.url)) return { close: () => {} };
  const retryMs = opts.retryMs ?? 10_000;
  const refreshMs = opts.refreshMs ?? 5 * 60_000;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const sendOnce = async (): Promise<boolean> => {
    try {
      await opts.call("fleet.send", {
        kind: "terminal.out",
        payload: {
          request_id: `page_url:${randomUUID()}`,
          exit_code: 0,
          output: "",
          truncated: false,
          decision: "permit",
          page_url: opts.url,
        },
      });
      return true;
    } catch (err) {
      opts.onError?.(err);
      return false;
    }
  };

  const schedule = (delayMs: number): void => {
    if (closed) return;
    timer = setTimeout(() => {
      if (closed) return;
      void sendOnce().then((ok) => schedule(ok ? refreshMs : retryMs));
    }, delayMs);
    timer.unref?.();
  };

  const ok = await sendOnce();
  schedule(ok ? refreshMs : retryMs);

  return {
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

export interface FleetStatusTracker {
  record(fromNodeId: string, kind: string, payload: unknown): boolean;
  enrich(status: unknown): Promise<unknown>;
}

export function createFleetStatusTracker(opts?: {
  stateDir?: string;
  overlordPageUrl?: () => Promise<string | undefined>;
}): FleetStatusTracker {
  const file = opts?.stateDir ? path.join(opts.stateDir, PERSIST_FILE) : undefined;
  const pageUrls = new Map<string, string>();

  if (file) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
      if (raw && typeof raw === "object") {
        for (const [k, v] of Object.entries(raw)) {
          if (k && isValidPageUrl(v)) pageUrls.set(k, v);
        }
      }
    } catch {
      /* no persisted file yet */
    }
  }

  const persist = (): void => {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(pageUrls), null, 2));
      fs.renameSync(tmp, file);
    } catch {
      /* best-effort persistence */
    }
  };

  return {
    record(fromNodeId: string, kind: string, payload: unknown): boolean {
      if (!fromNodeId || !PAGE_URL_KINDS.has(kind)) return false;
      if (!payload || typeof payload !== "object") return false;
      const pu = (payload as { page_url?: unknown }).page_url;
      if (!isValidPageUrl(pu)) return false;
      if (pageUrls.get(fromNodeId) === pu) return false;
      pageUrls.set(fromNodeId, pu);
      persist();
      return true;
    },

    async enrich(status: unknown): Promise<unknown> {
      if (!status || typeof status !== "object" || Array.isArray(status)) return status;
      const st = status as Record<string, unknown>;
      const nodes = Array.isArray(st.nodes)
        ? st.nodes.map((n) => {
            if (!n || typeof n !== "object") return n;
            const rec = n as Record<string, unknown>;
            const id = typeof rec.node_id === "string" ? rec.node_id : "";
            const pu = id ? pageUrls.get(id) : undefined;
            if (!pu || typeof rec.page_url === "string") return n;
            return { ...rec, page_url: pu };
          })
        : st.nodes;
      const ovUrl =
        typeof st.overlord_page_url === "string" && st.overlord_page_url
          ? st.overlord_page_url
          : await opts?.overlordPageUrl?.().catch(() => undefined);
      return {
        ...st,
        ...(nodes !== undefined ? { nodes } : {}),
        ...(ovUrl ? { overlord_page_url: ovUrl } : {}),
      };
    },
  };
}

export function wrapMissionsCoreWithPageUrls(
  base: MissionsCorePort,
  opts?: { stateDir?: string; overlordPageUrl?: () => Promise<string | undefined> },
): MissionsCorePort & { close(): void } {
  const tracker = createFleetStatusTracker(opts);
  const unsub = base.subscribe(["hello", "terminal.out"], (d) => {
    const from = d.from || d.envelope.sender || "";
    tracker.record(from, d.envelope.kind, d.envelope.payload);
  });

  return {
    hello: () => base.hello(),
    subscribe: (kinds, cb) => base.subscribe(kinds, cb),
    ledgerAppend: (events) => base.ledgerAppend(events),
    reply: (corrId, payload) => base.reply(corrId, payload),
    ledgerRead: (from_seq, limit) => base.ledgerRead(from_seq, limit),
    ...(base.ledgerReadImported ? { ledgerReadImported: (from_seq, limit) => base.ledgerReadImported!(from_seq, limit) } : {}),
    async call<T = unknown>(method: string, params?: unknown): Promise<T> {
      const res = await base.call<T>(method, params);
      if (method === "fleet.status") {
        return (await tracker.enrich(res)) as T;
      }
      return res;
    },
    close() {
      unsub();
    },
  };
}
