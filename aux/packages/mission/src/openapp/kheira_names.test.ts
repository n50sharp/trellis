// R104b (Kheira v0.1.0): the notes and messages the owner reads say Kheira; inside names stay as they are.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

import { noAnswerNote, notSetUpNote } from "./auto.ts";
import { DESKTOP_CLOSE_MESSAGE } from "./minion.ts";
import { OPEN_TAB_NOT_CONNECTED, OPEN_TAB_TOO_OLD } from "../browserext/service.ts";
import { MACHINES_BLOCK_HEAD } from "../assist/context.ts";
import { TASK_CONTEXT_HEAD } from "../chat/task_context.ts";
import { ELEVATED_REASON } from "../learn/uia_learn.ts";

test("R104b: the open-app fallback notes say Kheira, not Trellis", () => {
  assert.equal(notSetUpNote("ryzen"), "The Kheira browser add-on is not set up on ryzen, so this opened in Kheira's own browser.");
  assert.equal(noAnswerNote("ryzen"), "The Kheira browser add-on did not answer on ryzen, so this opened in Kheira's own browser.");
});

test("R104b: add-on, desktop and context messages say Kheira", () => {
  for (const s of [OPEN_TAB_NOT_CONNECTED, OPEN_TAB_TOO_OLD, DESKTOP_CLOSE_MESSAGE, MACHINES_BLOCK_HEAD, TASK_CONTEXT_HEAD, ELEVATED_REASON]) {
    assert.match(s, /Kheira/, s);
    assert.doesNotMatch(s, /Trellis/, s);
  }
});

test("R104b: inside names stay: the login header is still Trellis-Login", () => {
  const src = fs.readFileSync(new URL("../web/routes.ts", import.meta.url), "utf8");
  assert.match(src, /Trellis-Login/);
});
