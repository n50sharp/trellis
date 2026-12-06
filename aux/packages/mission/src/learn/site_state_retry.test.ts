// D110a (D108j review note): a keep() that fails at the start (the pane is not on the app yet) used to be cached as done, so the session never had a
// copy and nothing was put back. Now a failed keep() can be repeated once the pane is on the app; the first copy that is taken is the only one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { siteStateKeeper, type SiteStatePage } from "./site_state.ts";

const ORIGIN = "https://map.example.test";

function fakePage(state: { at: string; local: Array<[string, string]> }): SiteStatePage {
  return {
    send: async (method) => {
      if (method === "Runtime.evaluate") return { result: { value: state.at === ORIGIN ? JSON.stringify({ local: state.local, session: [] }) : null } };
      if (method === "Network.getAllCookies") return { cookies: [] };
      return {};
    },
  };
}

test("D110a: a keep() before the pane is on the app can be repeated; the first real copy stays the only one", async () => {
  const state = { at: "about:blank", local: [["panel", "closed"]] as Array<[string, string]> };
  let pane: SiteStatePage | undefined;
  const keeper = siteStateKeeper(() => pane, ORIGIN, { sleep: async () => {} });
  assert.equal(await keeper.keep(), false, "no pane yet");
  pane = fakePage(state);
  assert.equal(await keeper.keep(), false, "the pane is on a blank page");
  state.at = ORIGIN;
  assert.equal(await keeper.keep(), true, "now it is on the app: the copy is taken");
  state.local = [["panel", "open"]];
  assert.equal(await keeper.keep(), true, "kept");
  // the copy is the first one: what was written since is not it (putBack compares against the copy)
  let restored = "";
  const writer: SiteStatePage = { send: async (m, p) => ((m === "Runtime.evaluate" && typeof p?.["expression"] === "string" && (p["expression"] as string).includes('"closed"') && (restored = "closed")), fakePage(state).send(m, p)) };
  pane = writer;
  await keeper.putBack();
  assert.equal(restored, "closed");
});
