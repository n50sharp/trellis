// Test kit for the A10 controller: a fake core (ledger, blob, escalation broker, proc) and a fake browser on the
// pane.cdp stream that answers from recorded fixtures (the shop app's orders page). Not a test file itself.

import { createHash } from "node:crypto";
import { PassThrough } from "node:stream";
import type { CoreApi } from "./core.ts";

export type Decision = "approve" | "deny" | "expire" | "never";

export interface Logged {
  log: string[];
  events: Array<{ kind: string; payload: Record<string, unknown>; event_id: string }>;
}

function quad(x: number, y: number, w: number, h: number): number[] {
  return [x, y, x + w, y, x + w, y + h, x, y + h];
}

const AX = [
  { nodeId: "1", role: { type: "role", value: "RootWebArea" }, name: { type: "computedString", value: "Shop Orders" } },
  { nodeId: "2", role: { type: "role", value: "searchbox" }, name: { type: "computedString", value: "Search orders" }, backendDOMNodeId: 101, properties: [{ name: "editable", value: { type: "boolean", value: true } }] },
  { nodeId: "3", role: { type: "role", value: "button" }, name: { type: "computedString", value: "View order" }, backendDOMNodeId: 102 },
  { nodeId: "4", role: { type: "role", value: "button" }, name: { type: "computedString", value: "Delete order" }, backendDOMNodeId: 103 },
  { nodeId: "5", role: { type: "role", value: "textbox" }, name: { type: "computedString", value: "Account Password" }, backendDOMNodeId: 104, properties: [{ name: "editable", value: { type: "boolean", value: true } }] },
];
const DOM: Record<number, { quad: number[]; tag: string; attrs: string[] }> = {
  101: { quad: quad(20, 20, 200, 30), tag: "INPUT", attrs: ["type", "search"] },
  102: { quad: quad(240, 20, 100, 30), tag: "BUTTON", attrs: [] },
  103: { quad: quad(20, 80, 120, 30), tag: "BUTTON", attrs: [] },
  104: { quad: quad(20, 130, 200, 30), tag: "INPUT", attrs: ["type", "password", "autocomplete", "current-password"] },
};

export interface PageAnswer {
  status: number;
  type?: string;
  text: string;
  headers?: Record<string, string>;
  redirected?: boolean;
  url?: string;
}

export function fakeBrowser(sink: Logged) {
  const toBrowser = new PassThrough();
  const fromBrowser = new PassThrough();
  let url = "about:blank";
  let held: Record<string, string> | null = null;
  let holdLoad = false; // the page's load event waits for releaseLoad() (a slow page)
  let navError: string | null = null; // net error Page.navigate answers with (e.g. net::ERR_NAME_NOT_RESOLVED)
  // R75-4: what the page's own fetch answers (Runtime.evaluate of the learned-op expression). The login lives only here.
  let pageFetch: ((req: { method: string; url: string; headers: Record<string, string>; body?: string }) => PageAnswer) | null = null;
  const gone = new Set<number>();
  const boxless = new Set<number>(); // node still there but DOM.getBoxModel carries no model (display:none)
  const send = (m: unknown) => fromBrowser.write(`${JSON.stringify(m)}\0`);
  let buf = Buffer.alloc(0);
  toBrowser.on("data", (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    for (let i = buf.indexOf(0); i !== -1; i = buf.indexOf(0)) {
      const raw = buf.subarray(0, i).toString("utf8");
      buf = buf.subarray(i + 1);
      if (!raw) continue;
      const req = JSON.parse(raw) as { id: number; method: string; params?: Record<string, unknown>; sessionId?: string };
      const p = req.params ?? {};
      sink.log.push(`cdp:${req.method}${req.method === "Input.dispatchMouseEvent" ? `:${String(p.type)}` : ""}`);
      const sid = req.sessionId ? { sessionId: req.sessionId } : {};
      let result: unknown = {};
      let error: unknown;
      switch (req.method) {
        case "Target.getTargets":
          result = { targetInfos: [{ targetId: "T1", type: "page" }] };
          break;
        case "Target.attachToTarget":
          result = { sessionId: "S1" };
          break;
        case "Accessibility.getFullAXTree":
          result = { nodes: AX.filter((n) => !n.backendDOMNodeId || !gone.has(n.backendDOMNodeId)) };
          break;
        case "Page.getLayoutMetrics":
          result = { cssLayoutViewport: { clientWidth: 1280, clientHeight: 720 } };
          break;
        case "Page.getFrameTree":
          result = { frameTree: { frame: { id: "main", url } } };
          break;
        case "DOM.getBoxModel": {
          const id = Number(p.backendNodeId);
          if (gone.has(id)) error = { code: -32000, message: "No node with given id found" };
          else result = DOM[id] && !boxless.has(id) ? { model: { border: DOM[id]!.quad } } : {};
          break;
        }
        case "DOM.describeNode": {
          const d = DOM[Number(p.backendNodeId)];
          result = d ? { node: { nodeName: d.tag, attributes: d.attrs } } : { node: {} };
          break;
        }
        case "Page.navigate":
          if (navError) {
            result = { frameId: "main", loaderId: "L1", errorText: navError }; // Chrome: no load event, an error page
            break;
          }
          url = String(p.url);
          result = { frameId: "main" };
          queueMicrotask(() => {
            send({ method: "Page.frameNavigated", params: { frame: { id: "main", url } }, ...sid });
            if (holdLoad) held = sid;
            else send({ method: "Page.loadEventFired", params: { timestamp: 1 }, ...sid });
          });
          break;
        case "Runtime.evaluate": {
          const m = /const q = (\{[\s\S]*?\});\n/.exec(String(p.expression ?? ""));
          if (!m || !pageFetch) {
            result = { result: { value: { ok: false, error: "this fake page has no fetch" } } };
            break;
          }
          const q = JSON.parse(m[1]!) as { method: string; url: string; headers: Record<string, string>; body?: string };
          const a = pageFetch(q);
          result = {
            result: {
              value: { ok: true, status: a.status, type: a.type ?? "application/json", retryAfter: a.headers?.["retry-after"] ?? "", mitigated: a.headers?.["cf-mitigated"] ?? "", url: a.url ?? q.url, redirected: a.redirected ?? false, truncated: false, text: a.text },
            },
          };
          break;
        }
        case "Page.captureScreenshot":
          result = { data: Buffer.from(`jpeg-${sink.log.length}`).toString("base64") };
          break;
      }
      send(error ? { id: req.id, error, ...sid } : { id: req.id, result, ...sid });
    }
  });
  return {
    stream: { readable: fromBrowser, writable: toBrowser },
    emit: (method: string, params: Record<string, unknown>) => send({ method, params, sessionId: "S1" }),
    holdLoad: (on: boolean) => { holdLoad = on; },
    releaseLoad: () => { if (held) send({ method: "Page.loadEventFired", params: { timestamp: 2 }, ...held }); held = null; },
    failNavigate: (errorText: string | null) => { navError = errorText; },
    /** The answer of the page's own fetch (the learned-op expression); null makes it fail. */
    setPageFetch: (f: typeof pageFetch) => { pageFetch = f; },
    removeNode: (id: number) => gone.add(id),
    hideBox: (id: number) => boxless.add(id),
    end: () => fromBrowser.end(),
  };
}

export function fakeCore(opts: { decision?: Decision } = {}) {
  const sink: Logged = { log: [], events: [] };
  const browser = fakeBrowser(sink);
  const tickets = new Map<string, { digest: string; used: boolean; args: Record<string, unknown> }>();
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let n = 0;
  const state = { decision: opts.decision ?? "approve" as Decision };
  const api: CoreApi = {
    async call<T>(method: string, params?: unknown, o?: { signal?: AbortSignal }): Promise<T> {
      const p = (params ?? {}) as Record<string, unknown>;
      calls.push({ method, params: p });
      if (method === "ledger.append") {
        const out = [];
        for (const e of p.events as Array<{ kind: string; payload: Record<string, unknown> }>) {
          const event_id = `ev-${++n}`;
          sink.events.push({ kind: e.kind, payload: e.payload, event_id });
          sink.log.push(`ledger:${e.kind}`);
          out.push({ event_id, seq: n });
        }
        return out as T;
      }
      sink.log.push(`api:${method}`);
      switch (method) {
        case "proc.launch":
          return { launch_id: "p-01TEST", proxy_token: "tok-123", pid: 7, os_user: "trellis-a-agent" } as T;
        case "proc.signal":
          return { ok: true } as T;
        case "blob.put":
          return { sha256: `sha256:${createHash("sha256").update(Buffer.from(String(p.data), "base64")).digest("hex")}`, size: 1 } as T;
        case "escalate": {
          const id = `esc-${tickets.size + 1}`;
          const args = p.args as Record<string, unknown>;
          tickets.set(id, { digest: String(args.digest), used: false, args });
          return { escalation_id: id, request_id: `req-${tickets.size}`, state: "pending", digest: args.digest } as T;
        }
        case "escalation.status": {
          const d = state.decision;
          if (d === "never") {
            await new Promise((r, j) => {
              const t = setTimeout(r, Math.min(Number(p.wait_ms), 200));
              o?.signal?.addEventListener("abort", () => {
                clearTimeout(t);
                j(Object.assign(new Error("aborted"), { code: "aborted" }));
              });
            });
            return { state: "pending" } as T;
          }
          return { state: d === "approve" ? "approved" : d === "deny" ? "denied" : "expired" } as T;
        }
        case "escalation.consume": {
          const t = tickets.get(String(p.escalation_id));
          if (!t || t.used || t.digest !== p.digest) throw Object.assign(new Error("already used or digest differs"), { code: "E_CONFLICT" });
          t.used = true;
          return { state: "done" } as T;
        }
      }
      throw Object.assign(new Error(`fake core: ${method} not handled`), { code: "E_NOT_IMPLEMENTED" });
    },
    async openStream(method: string) {
      sink.log.push(`api:${method}`);
      return browser.stream;
    },
  };
  return { api, sink, browser, calls, tickets, state };
}
