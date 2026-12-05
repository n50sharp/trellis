// R118 review: an ask about an app with no learned address settings never gets another app's settings.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pickVocab } from "./vocab.ts";
import type { AppAddressVocab } from "./types.ts";

const shop = { v: 1, origin: "https://shop.test", app: "Shop App", keys: [], updated_at: "2026-12-05T00:00:00Z" } as unknown as AppAddressVocab;
const map = { v: 1, origin: "https://map.test", app: "Map App", keys: [], updated_at: "2026-12-04T00:00:00Z" } as unknown as AppAddressVocab;

test("pickVocab: the app named in the ask, by name or host", () => {
  assert.equal(pickVocab([shop, map], "what address settings does Map App use")?.origin, "https://map.test");
  assert.equal(pickVocab([shop, map], "settings for shop.test")?.origin, "https://shop.test");
});

test("pickVocab: an app that was never explored gets nothing, not another app's settings", () => {
  assert.equal(pickVocab([shop], "what address settings does Bank App use"), undefined);
});

test("pickVocab: an empty ask gets the newest", () => {
  assert.equal(pickVocab([shop, map], "")?.origin, "https://shop.test");
  assert.equal(pickVocab([], ""), undefined);
});
