// Canvas embed mode and ?pane= query parsing (specs/015-ui-flow/spec.md scenario 4, design decision 8).

/**
 * Parse ?pane=<node>%00<pane> (or bare <pane>) and &embed=1 from window.location.search.
 * @param {string | undefined | null} search
 * @returns {{ pane: { node: string, pane: string } | null, embed: boolean }}
 */
export function parseEmbed(search) {
  const params = new URLSearchParams(typeof search === "string" ? search : "");
  const embed = params.get("embed") === "1";
  const raw = params.get("pane");
  if (!raw) {
    return { pane: null, embed };
  }
  const sep = raw.indexOf("\0");
  if (sep >= 0) {
    const node = raw.slice(0, sep);
    const pane = raw.slice(sep + 1);
    return { pane: pane ? { node, pane } : null, embed };
  }
  return { pane: { node: "", pane: raw }, embed };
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
