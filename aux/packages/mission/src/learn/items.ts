// R119 (Kheira v1.0.6, docs 68 item 6) explore past a selection. Many buttons (follow, details) only show on a selected item's card, so
// exploring has to open cards. Three pure helpers, all generic (nothing names an app):
//   - findItemLists: the app's own lists of things to pick from ("Items in view", "Search results", "Nearby"): a heading that says it is a
//     list, over two or more named entries. These entries are not features to press one by one ("Use Alpha"); they are items to open.
//   - cardButtons: what a selected item's card adds: the safe, named buttons on the page after the pick that were not there before.
//   - itemSkillName: the plain name of a card button's skill, with the [item] blank ("Follow [item]").
// Runtime: learn/objective.ts (the item-card pass). The page can also say what is under a point (a canvas has no names to click); that is
// offered to the agent in the explore-an-app skill and the explore prompt, and the item is then picked here by name from the list it names.

import { exploreCheck, type ExploreView } from "./explore.ts";

type Ref = ExploreView["refs"][number] & { heading?: string };

/** A heading that says the entries under it are things to pick from. */
const LIST_HEADING = /\b(results?|in view|nearby|near you|matches|matching|found|visible|around|list of|suggestions?)\b/i;
/** What a list entry can be on the page: a link, a clickable row, an option, a tree or grid entry. */
const ENTRY_ROLES = new Set(["link", "option", "treeitem", "gridcell", "clickable", "listitem", "row"]);
const MAX_ITEMS = 40;

export interface ItemList {
  /** The list's heading, as the page words it. */
  heading: string;
  /** The page address the list was seen on. */
  url: string;
  /** The names of the entries, in page order. */
  items: string[];
}

const clean = (s: string): string => s.replace(/\s+/g, " ").trim();
const keyOf = (s: string): string => clean(s).toLowerCase();

/** Is this ref an entry of a list? Returns the heading it sits under. */
function entryHeading(r: Ref): string | undefined {
  const h = typeof r.heading === "string" ? clean(r.heading) : "";
  if (h === "" || !LIST_HEADING.test(h) || !ENTRY_ROLES.has(r.role) || r.sensitive) return undefined;
  const n = clean(r.name);
  return n === "" || n.length > 60 ? undefined : h;
}

/** The item lists on this screen. A list needs a list-like heading and at least two differently named, safe entries. */
export function findItemLists(view: ExploreView, appOrigin: string): ItemList[] {
  const groups = new Map<string, string[]>();
  for (const r of view.refs as Ref[]) {
    const h = entryHeading(r);
    if (h === undefined) continue;
    if (!exploreCheck({ kind: "click", ref: r.ref }, { view, appOrigin }).ok) continue;
    const names = groups.get(h) ?? [];
    if (names.length < MAX_ITEMS && !names.some((x) => keyOf(x) === keyOf(r.name))) names.push(clean(r.name));
    groups.set(h, names);
  }
  return [...groups.entries()].filter(([, names]) => names.length >= 2).map(([heading, items]) => ({ heading, url: view.url, items }));
}

/** The refs of this screen that are entries of an item list (so they are not offered as features). */
export function itemRefs(view: ExploreView): Set<string> {
  const out = new Set<string>();
  const groups = new Map<string, string[]>();
  for (const r of view.refs as Ref[]) {
    const h = entryHeading(r);
    if (h === undefined) continue;
    const g = groups.get(h) ?? [];
    g.push(r.ref);
    groups.set(h, g);
  }
  for (const g of groups.values()) if (g.length >= 2) for (const ref of g) out.add(ref);
  return out;
}

const FEATURE_ROLES = new Set(["button", "tab", "menuitem", "link", "switch", "checkbox", "clickable"]);

/** The buttons a selected item's card adds: named, safe to press, not on the page before the pick, and not the item's own name. */
export function cardButtons(before: ExploreView, after: ExploreView, itemName: string, appOrigin: string): Ref[] {
  const old = new Set(before.refs.map((r) => keyOf(r.name)));
  const out: Ref[] = [];
  const seen = new Set<string>();
  for (const r of after.refs as Ref[]) {
    const name = clean(r.name);
    const k = keyOf(name);
    if (name === "" || name.length > 40 || k === keyOf(itemName) || old.has(k) || seen.has(k) || r.sensitive || !FEATURE_ROLES.has(r.role)) continue;
    if (!exploreCheck({ kind: "click", ref: r.ref }, { view: after, appOrigin }).ok) continue;
    seen.add(k);
    out.push(r);
  }
  return out;
}

/** A noun at the end: "Show details" reads "Show details of [item]". */
const ENDS_IN_NOUN = /\b(details?|info|information|history|profile|status|route|card|page|summary)$/i;

/** The plain name of the skill of a card button, with the [item] blank: "Follow [item]", "Show details of [item]". */
export function itemSkillName(button: string): string {
  const b = clean(button);
  const words = b.split(" ");
  return words.length > 1 && ENDS_IN_NOUN.test(b) ? `${b} of [item]` : `${b} [item]`;
}
