import { test } from "node:test";
import assert from "node:assert/strict";
import { PACKAGE } from "./index.ts";

test("placeholder", () => assert.equal(PACKAGE, "@trellis/agent-runtime"));
