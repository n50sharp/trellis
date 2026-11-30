// Browser extension on this node (card t_67ea0d28; docs/spec/01-prd.md E16-S18). Wires the mission/browserext service to
// the node: attached tabs become panes in the pane tools (list, snapshot, act answered over the extension session),
// their screencast frames and nav items go to the canvas through live.publish like any pane, every act is a
// pane_action in the ledger, and the HTTP routes and WebSocket upgrade are what panes.ts / minion pages mount.
import {
  BrowserExtService,
  createBrowserExtHttp,
  type BrowserExtHttp,
  type ExtPaneEvent,
} from "../../mission/src/browserext/index.ts";
import { canonicalJson } from "../../pane/src/driver/safety.ts";
import { fenceUntrustedPageText } from "../../pane/src/driver/sensitive.ts";
import { OverlayPublisher, type SerialPublisher } from "../../pane/src/live/index.ts";
import { SHOT_MAX_CHARS, SHOT_QUALITIES } from "./fleet_panes.ts";

/** The part of the core client the wiring uses (the pane CoreApi: ledger.append). */
export interface BrowserExtCore {
  call<T = unknown>(method: string, params?: unknown): Promise<T>;
}

export interface BrowserExtWiring {
  service: BrowserExtService;
  http: BrowserExtHttp;
  /** The pane controller (or null when the node has no CDP) with the extension's panes merged in. */
  panes<T extends object>(base: T | null): T;
  /** D34/D36: a picture of an attached tab that fits the fleet limit, asked of the extension at stepped quality (40/25/12)
   * like a CDP pane; "waiting" = attached but no picture yet; undefined = no such tab. */
  shot(paneId: string): Promise<{ jpeg: Uint8Array } | "waiting" | undefined>;
}

/** The node's browser extension, for the fleet pane_op path (list + screenshot work with no CDP pane controller). Set by main.ts. */
let nodeExt: BrowserExtWiring | null = null;
export function setNodeBrowserExt(w: BrowserExtWiring | null): void {
  nodeExt = w;
}
export function nodeBrowserExt(): BrowserExtWiring | null {
  return nodeExt;
}

export interface BrowserExtWiringOptions {
  nodeId: () => string;
  core: BrowserExtCore;
  publisher: SerialPublisher;
  onError?: (err: unknown) => void;
  requestTimeoutMs?: number;
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

export function createBrowserExt(o: BrowserExtWiringOptions): BrowserExtWiring {
  const t0 = performance.now();
  const clock = (): number => performance.now() - t0;
  const fail = (what: string) => (err: unknown): void => o.onError?.(new Error(`browser extension: ${what}: ${err instanceof Error ? err.message : String(err)}`));
  const overlay = (paneId: string): OverlayPublisher => new OverlayPublisher({ publisher: o.publisher, paneId, paneClock: clock });
  const bare = (paneId: string, item: Record<string, unknown>): Promise<unknown> =>
    o.publisher.publish({ kind: "live.overlay", pane_id: paneId, body_type: "application/json" }, Buffer.from(canonicalJson({ ...item, t_ms: Math.round(clock()) }), "utf8"));

  // D34: the newest picture of each tab, and the newest one small enough for the fleet (a big one is skipped, not re-encoded)
  const frames = new Map<string, { last: Uint8Array; fit?: Uint8Array }>();
  const fits = (j: Uint8Array): boolean => Math.ceil(j.length / 3) * 4 <= SHOT_MAX_CHARS;

  const onPane = (ev: ExtPaneEvent): void => {
    if (ev.type === "detached") {
      frames.delete(ev.pane_id);
      void bare(ev.pane_id, { item: "pane_closed" }).catch(fail("pane_closed"));
      return;
    }
    // nav gives the canvas the tab's title and origin (the pickers show the title)
    void bare(ev.pane.pane_id, { item: "nav", title: ev.pane.title, origin: originOf(ev.pane.url), url: ev.pane.url }).catch(fail("nav"));
  };

  const service = new BrowserExtService({
    nodeId: o.nodeId,
    ...(o.requestTimeoutMs ? { requestTimeoutMs: o.requestTimeoutMs } : {}),
    // one pane_action per act, like the pane controller writes (ledger.append, kind pane_action)
    audit: async (agentId, payload) => {
      const r = await o.core.call<Array<{ event_id?: string }>>("ledger.append", {
        events: [{ agent_id: agentId, kind: "pane_action", sensitivity: "internal", payload }],
      });
      return Array.isArray(r) ? r[0]?.event_id : undefined;
    },
    onFrame: (paneId, f) => {
      const prev = frames.get(paneId);
      frames.set(paneId, { last: f.jpeg, ...(fits(f.jpeg) ? { fit: f.jpeg } : prev?.fit ? { fit: prev.fit } : {}) });
      void o.publisher
        .publish(
          {
            kind: "live.frame",
            pane_id: paneId,
            body_type: "image/jpeg",
            t_ms: Math.round(clock()),
            profile: "full",
            source: "cdp",
            w: f.w,
            h: f.h,
            css_w: f.w,
            css_h: f.h,
            scale: 1,
            scroll_x: 0,
            scroll_y: 0,
            quality: 70,
            step: Math.max(0, f.step),
            masked: 0,
            lease: { state: "agent", holder: "agent" },
          },
          f.jpeg,
        )
        .catch(fail("frame"));
    },
    onPane,
    onAction: (paneId, item) => {
      void overlay(paneId).action(item).catch(fail("action"));
    },
    ...(o.onError ? { onError: o.onError } : {}),
  });

  type Panes = {
    open?: (p: Record<string, unknown>) => Promise<unknown>;
    list?: (agentId?: string) => unknown[];
    snapshot?: (paneId: string, agentId: string, opts?: { full?: boolean }) => Promise<unknown>;
    act?: (paneId: string, agentId: string, request: Record<string, unknown>, opts?: { intent?: string; signal?: AbortSignal }) => Promise<unknown>;
    yieldLease?: (paneId: string, agentId: string, reason?: string) => Promise<unknown>;
    setCanvas?: (slots: { main?: string | null; second?: string | null }) => void;
  };
  const unavailable = (what: string) => Object.assign(new Error(`${what}: no browser pane controller on this node`), { code: "E_UNAVAILABLE" });

  return {
    service,
    http: createBrowserExtHttp(service),
    async shot(paneId) {
      if (!service.list().some((p) => p.pane_id === paneId)) return undefined;
      // D36: the live screencast frame (JPEG q60, 1280x800) is 110k-175k chars on a real page, over the fleet limit, so ask
      // the extension for a one-off picture and step the quality down until it fits (the screencast is left alone)
      let asked: unknown;
      // an older extension (no "shot" in its hello) is not asked: the D34 behaviour stays (a fitting live frame, else waiting)
      if (!service.canShot(paneId)) {
        const f = frames.get(paneId);
        const jpeg = f && (fits(f.last) ? f.last : f.fit);
        return jpeg ? { jpeg } : "waiting";
      }
      for (const quality of SHOT_QUALITIES) {
        try {
          const r = await service.shot(paneId, quality);
          if (fits(r.jpeg)) return { jpeg: r.jpeg };
        } catch (err) {
          asked = err; // an older extension that cannot answer, a closed tab, a timeout: use a screencast frame if one fits
          break;
        }
      }
      const f = frames.get(paneId);
      const jpeg = f && (fits(f.last) ? f.last : f.fit);
      if (jpeg) return { jpeg };
      if (asked && !f) throw asked;
      throw Object.assign(new Error("E_UNAVAILABLE: the picture is too large to send"), { code: "E_UNAVAILABLE" });
    },
    panes<T extends object>(base: T | null): T {
      const b = (base ?? {}) as Panes;
      const own: Panes = {
        open: async (p) => {
          if (!b.open) throw unavailable("pane_open");
          return b.open(p);
        },
        list: (agentId) => [...(b.list ? b.list(agentId) : []), ...service.list()],
        async snapshot(paneId, agentId, opts) {
          if (!service.isExtId(paneId)) {
            if (!b.snapshot) throw unavailable("pane_snapshot");
            return b.snapshot(paneId, agentId, opts);
          }
          const r = await service.snapshot(paneId, opts);
          return { text: fenceUntrustedPageText(r.text), url: r.url };
        },
        async act(paneId, agentId, request, opts) {
          if (!service.isExtId(paneId)) {
            if (!b.act) throw unavailable("pane_act");
            return b.act(paneId, agentId, request, opts);
          }
          const r = await service.act(paneId, agentId, request, opts);
          return r.snapshot ? { ...r, snapshot: { text: fenceUntrustedPageText(r.snapshot.text) } } : r;
        },
        async yieldLease(paneId, agentId, reason) {
          if (!service.isExtId(paneId)) {
            if (!b.yieldLease) throw unavailable("pane_lease");
            return b.yieldLease(paneId, agentId, reason);
          }
          throw Object.assign(new Error("a tab the owner attached cannot be yielded; the owner detaches it in the extension"), { code: "E_FORBIDDEN" });
        },
        setCanvas(slots) {
          service.setCanvas(slots);
          b.setCanvas?.(slots);
        },
      };
      return new Proxy((base ?? {}) as object, {
        get(t, p) {
          if (Object.prototype.hasOwnProperty.call(own, p)) return (own as Record<PropertyKey, unknown>)[p];
          const v = Reflect.get(t, p, t);
          return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
        },
      }) as T;
    },
  };
}
