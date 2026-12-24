// Canvas embed mode and ?pane= query parsing (specs/015-ui-flow/spec.md scenario 4, design decision 8).

/**
 * Parse ?pane=<node>%00<pane> (or bare <pane>) and &embed=1 from window.location.search.
 * @param {string | undefined | null} search
 * @returns {{ pane: { node: string, pane: string } | null, embed: boolean, navError?: string }}
 */
export function parseEmbed(search) {
  const params = new URLSearchParams(typeof search === "string" ? search : "");
  const embed = params.get("embed") === "1";
  // why the machine could not reach the pane's address (the Open app form's answer); shown instead of a blank frame
  const navError = (params.get("nav_error") || "").slice(0, 400);
  const extra = navError ? { navError } : {};
  const raw = params.get("pane");
  if (!raw) {
    return { pane: null, embed, ...extra };
  }
  const sep = raw.indexOf("\0");
  if (sep >= 0) {
    const node = raw.slice(0, sep);
    const pane = raw.slice(sep + 1);
    return { pane: pane ? { node, pane } : null, embed, ...extra };
  }
  return { pane: { node: "", pane: raw }, embed, ...extra };
}

/**
 * Find the matching pane entry from /api/panes for a parsed ?pane= target.
 * @param {{ node: string, pane: string } | null} parsedPane
 * @param {Array<{ node_id: string, pane_id: string }>} panes
 */
export function pickEmbedPane(parsedPane, panes) {
  if (!parsedPane || !Array.isArray(panes) || panes.length === 0) {
    return null;
  }
  if (parsedPane.node) {
    return panes.find((p) => p.node_id === parsedPane.node && p.pane_id === parsedPane.pane) ?? null;
  }
  return panes.find((p) => p.pane_id === parsedPane.pane) ?? null;
}

/**
 * The pane the canvas shows after each /api/panes poll.
 * An embedded canvas that names its pane (?pane=<node>%00<pane>, the operate page's iframe) shows exactly that pane,
 * listed or not: /api/panes only lists panes that already published something (a frame, an overlay item), and a pane
 * the owner has just opened with "Open app..." has not, so falling back to the first listed pane showed another
 * app (the demo orders console) whatever address the owner had chosen. Streaming the pane is what makes it listed.
 * Otherwise: the current selection if still listed, a bare ?pane= found in the list, else the first listed pane.
 * @param {{ node: string, pane: string } | null} parsedPane
 * @param {Array<{ node_id: string, pane_id: string }>} panes
 * @param {string} currentValue `${node}\0${pane}` of the current selection, or ""
 * @returns {{ node_id: string, pane_id: string, node_name?: string } | null}
 */
export function chooseEmbedPane(parsedPane, panes, currentValue = "") {
  const list = Array.isArray(panes) ? panes : [];
  if (parsedPane?.node && parsedPane.pane) {
    const found = pickEmbedPane(parsedPane, list);
    return found ?? { node_id: parsedPane.node, pane_id: parsedPane.pane, node_name: parsedPane.node, lease: { state: "agent", holder: "agent" }, unlisted: true };
  }
  const match = list.find((p) => `${p.node_id}\0${p.pane_id}` === currentValue);
  return match ?? pickEmbedPane(parsedPane, list) ?? list[0] ?? null;
}
