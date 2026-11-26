// Minion side of the owner "Open app..." action (card t_da4bf081): opens a browser pane on the node's own A10 controller
// (the same PaneController.open the mission tasks use through paneAppHost) and answers the overlord.
// Carrier: fleet kind terminal.run with payload {request_id, open_app|close_app}; the answer is terminal.out with
// payload {request_id, open_app_result}. Errors keep the controller's own message so a Windows defect reads plainly.
import { validateAppUrl } from "./url.ts";

export interface OpenAppPanes {
  open(p: { agentId: string; sessionId?: string; url: string; stamp?: Record<string, string> }): Promise<{ pane: { pane_id: string; title?: string } }>;
  close(paneId: string, reason: string): Promise<void>;
}

export interface OpenAppMinionDeps {
  panes: () => OpenAppPanes | null | undefined;
  agent: () => Promise<string | undefined>;
  send: (kind: string, payload: Record<string, unknown>) => Promise<unknown>;
  onError: (err: unknown) => void;
}

export interface OpenAppMinion {
  /** true when the payload was an open_app/close_app request (handled here, not a terminal command) */
  handles(payload: unknown): boolean;
  handle(payload: unknown): Promise<void>;
}

export function createOpenAppMinion(d: OpenAppMinionDeps): OpenAppMinion {
  const seen = new Set<string>();
  const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
  return {
    handles(payload) {
      const p = obj(payload);
      return !!p && (obj(p.open_app) !== null || obj(p.close_app) !== null);
    },
    async handle(payload) {
      const p = obj(payload);
      if (!p || typeof p.request_id !== "string" || p.request_id === "") return;
      const request_id = p.request_id;
      if (seen.has(request_id)) return; // a redelivered request opens one pane
      seen.add(request_id);
      // The core validates every fleet payload: terminal.out requires request_id, exit_code, output, truncated and decision
      // (payloads/terminal.out.json). The answer proper rides in open_app_result; the rest is the schema's envelope.
      const reply = (open_app_result: Record<string, unknown>): Promise<unknown> => {
        const err = open_app_result.error as { message?: unknown } | undefined;
        return d.send("terminal.out", {
          request_id,
          exit_code: err ? 1 : 0,
          output: "",
          truncated: false,
          decision: err ? "stopped" : "permit",
          ...(err && typeof err.message === "string" ? { error: err.message } : {}),
          open_app_result,
        }).catch(d.onError);
      };
      const fail = (code: string, message: string): Promise<unknown> => reply({ error: { code, message } });
      try {
        const panes = d.panes();
        if (!panes) return void (await fail("E_UNAVAILABLE", "this machine has no browser pane controller"));
        const open = obj(p.open_app);
        if (open) {
          const v = validateAppUrl(open.url); // never trust the overlord's check alone
          if (!v.ok) return void (await fail("E_BAD_REQUEST", v.message));
          const agentId = await d.agent();
          if (!agentId) return void (await fail("E_UNAVAILABLE", "no agent on this machine"));
          const title = typeof open.title === "string" && open.title.trim() ? open.title.trim() : v.value.host;
          const stamp: Record<string, string> = {
            source: "owner_open_app",
            url: v.value.url,
            title,
          };
          if (typeof open.mission_id === "string") stamp.mission_id = open.mission_id;
          if (typeof open.by === "string") stamp.opened_by = open.by;
          if (open.canvas === "main" || open.canvas === "second") stamp.in_canvas = open.canvas;
          const opened = await panes.open({ agentId, url: v.value.url, stamp });
          const finalTitle = typeof opened.pane.title === "string" && opened.pane.title.trim() ? opened.pane.title : title;
          return void (await reply({
            pane_id: opened.pane.pane_id,
            url: v.value.url,
            title: finalTitle,
            source: "owner_open_app",
            ...(stamp.opened_by ? { opened_by: stamp.opened_by } : {}),
          }));
        }
        const close = obj(p.close_app);
        if (close && typeof close.pane_id === "string" && close.pane_id) {
          await panes.close(close.pane_id, "owner_close");
          return void (await reply({ pane_id: close.pane_id }));
        }
        await fail("E_BAD_REQUEST", "unknown request");
      } catch (err) {
        const code = err && typeof err === "object" && typeof (err as { code?: unknown }).code === "string" ? (err as { code: string }).code : "E_OPEN_FAILED";
        // an unreachable address leaves the pane open (the owner may fix the network and retry): name it so the canvas can show it
        const kept = err && typeof err === "object" && typeof (err as { paneId?: unknown }).paneId === "string" ? (err as { paneId: string }).paneId : "";
        await reply({ error: { code, message: err instanceof Error ? err.message : String(err), ...(kept ? { pane_id: kept } : {}) } });
      }
    },
  };
}
