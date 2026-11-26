// Assist operate context: normalizes canvas pane context from the Operation page and formats "the app on screen is ...".

export interface CanvasPaneContext {
  node_id: string;
  pane_id: string;
  url: string;
  title?: string;
}

export interface OperateCanvasContext {
  main_canvas: CanvasPaneContext | null;
  second_canvas: CanvasPaneContext | null;
}

function normalizeSlot(raw: unknown): CanvasPaneContext | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const node_id = typeof o.node_id === "string" ? o.node_id.trim() : "";
  const pane_id = typeof o.pane_id === "string" ? o.pane_id.trim() : "";
  const url = typeof o.url === "string" ? o.url.trim() : "";
  const title = typeof o.title === "string" ? o.title.trim() : "";
  if (!pane_id || !url) return null;
  return {
    node_id,
    pane_id,
    url,
    ...(title ? { title } : {}),
  };
}

/** Validates and normalizes { main_canvas, second_canvas } from an Operation chat turn. */
export function normalizeCanvasContext(raw: unknown): OperateCanvasContext {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { main_canvas: null, second_canvas: null };
  }
  const o = raw as Record<string, unknown>;
  return {
    main_canvas: normalizeSlot(o.main_canvas),
    second_canvas: normalizeSlot(o.second_canvas),
  };
}

function describePane(p: CanvasPaneContext): string {
  const label = p.title ? `${p.title} (${p.url})` : p.url;
  const where = p.node_id ? ` on ${p.node_id}, pane ${p.pane_id}` : `, pane ${p.pane_id}`;
  return `${label}${where}`;
}

/** Formats the canvas panes for the assist prompt so "click Agents" acts on the on-screen pane. */
export function formatCanvasContext(raw?: OperateCanvasContext | null): string {
  const ctx = normalizeCanvasContext(raw);
  const parts: string[] = [];
  if (ctx.main_canvas) parts.push(`The app on screen in the main canvas is ${describePane(ctx.main_canvas)}.`);
  if (ctx.second_canvas) parts.push(`The second canvas shows ${describePane(ctx.second_canvas)}.`);
  if (parts.length === 0) return "No app is shown on the canvas.";
  return parts.join(" ");
}

/** Builds an AssistDeps.context function that merges the mission snapshot with the current canvas panes. */
export function createOperateContext(deps: {
  base?: (missionId: string) => Promise<Record<string, unknown>> | Record<string, unknown>;
  canvas?: (missionId: string) => Promise<OperateCanvasContext | null | undefined> | OperateCanvasContext | null | undefined;
}): (missionId: string) => Promise<Record<string, unknown>> {
  return async (missionId: string) => {
    const [base, rawCanvas] = await Promise.all([
      deps.base ? deps.base(missionId) : {},
      deps.canvas ? deps.canvas(missionId) : null,
    ]);
    const canvas = normalizeCanvasContext(rawCanvas);
    return {
      ...base,
      main_canvas: canvas.main_canvas,
      second_canvas: canvas.second_canvas,
      on_screen: formatCanvasContext(canvas),
    };
  };
}
