import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  ACTION_RISK,
  actionDigest,
  canonicalJson,
  classifyAction,
  validatePaneUrl,
} from "./safety.ts";
// namespace import: a missing export fails its own test, not the whole file
import * as safety from "./safety.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const urlGuardPath = resolve(__dirname, "../../../../../core/internal/egress/testdata/urlguard.json");

interface UrlGuardFixture {
  cases: {
    metadata: Array<{ label: string; url: string }>;
    unreadable: Array<{ label: string; url: string }>;
    secret_in_url: Array<{ label: string; url: string }>;
    not_metadata: Array<{ label: string; url: string }>;
  };
}

describe("safety classifier (>= 30 cases), URL guard, and action digest", () => {
  test("classifies at least 30 action cases across SAFE, APPROVAL (all 5 irreversible classes), and BLOCKED", () => {
    const cases: Array<{
      label: string;
      input: Parameters<typeof classifyAction>[0];
      wantRisk: "SAFE" | "APPROVAL" | "BLOCKED";
      wantClass?: string;
    }> = [
      // SAFE actions (1..12)
      { label: "01 click benign button", input: { kind: "click", target: { role: "button", name: "View details" } }, wantRisk: "SAFE", wantClass: "none" },
      { label: "02 click search button", input: { kind: "click", target: { role: "button", name: "Search", inputType: "submit" } }, wantRisk: "SAFE", wantClass: "none" },
      { label: "03 click pagination link", input: { kind: "click", target: { role: "link", name: "Next page" } }, wantRisk: "SAFE", wantClass: "none" },
      { label: "04 click filter checkbox", input: { kind: "click", target: { role: "checkbox", name: "In stock only" } }, wantRisk: "SAFE", wantClass: "none" },
      { label: "05 type into search box", input: { kind: "type", target: { role: "searchbox", name: "Search orders" }, text: "ORD-42" }, wantRisk: "SAFE", wantClass: "none" },
      { label: "06 type into quantity input", input: { kind: "type", target: { role: "textbox", name: "Quantity" }, text: "3" }, wantRisk: "SAFE", wantClass: "none" },
      { label: "07 select shipping speed", input: { kind: "select", target: { role: "combobox", name: "Shipping speed" }, value: "standard" }, wantRisk: "SAFE", wantClass: "none" },
      { label: "08 key Tab navigation", input: { kind: "key", key: "Tab", focused: { role: "textbox", name: "Search" } }, wantRisk: "SAFE", wantClass: "none" },
      { label: "09 key Enter in searchbox", input: { kind: "key", key: "Enter", focused: { role: "searchbox", name: "Search orders" } }, wantRisk: "SAFE", wantClass: "none" },
      { label: "10 scroll viewport", input: { kind: "scroll" }, wantRisk: "SAFE", wantClass: "none" },
      { label: "11 navigate ordinary https", input: { kind: "navigate", url: "https://shop.example/orders" }, wantRisk: "SAFE", wantClass: "none" },
      { label: "12 wait & screenshot", input: { kind: "screenshot" }, wantRisk: "SAFE", wantClass: "none" },

      // APPROVAL: pay (13..16)
      { label: "13 click Pay Now", input: { kind: "click", target: { role: "button", name: "Pay $49.00" } }, wantRisk: "APPROVAL", wantClass: "pay" },
      { label: "14 click Checkout", input: { kind: "click", target: { role: "button", name: "Proceed to Checkout" } }, wantRisk: "APPROVAL", wantClass: "pay" },
      { label: "15 click Place order", input: { kind: "click", target: { role: "button", name: "Place Order" } }, wantRisk: "APPROVAL", wantClass: "pay" },
      { label: "16 click Subscribe", input: { kind: "click", target: { role: "button", name: "Subscribe Pro Plan" } }, wantRisk: "APPROVAL", wantClass: "pay" },

      // APPROVAL: delete (17..20)
      { label: "17 click Delete order", input: { kind: "click", target: { role: "button", name: "Delete order" } }, wantRisk: "APPROVAL", wantClass: "delete" },
      { label: "18 click Remove item", input: { kind: "click", target: { role: "button", name: "Remove user" } }, wantRisk: "APPROVAL", wantClass: "delete" },
      { label: "19 click Revoke token", input: { kind: "click", target: { role: "button", name: "Revoke key" } }, wantRisk: "APPROVAL", wantClass: "delete" },
      { label: "20 click Close account", input: { kind: "click", target: { role: "button", name: "Close account" } }, wantRisk: "APPROVAL", wantClass: "delete" },

      // APPROVAL: send (21..24)
      { label: "21 click Send message", input: { kind: "click", target: { role: "button", name: "Send email" } }, wantRisk: "APPROVAL", wantClass: "send" },
      { label: "22 click Publish post", input: { kind: "click", target: { role: "button", name: "Publish release" } }, wantRisk: "APPROVAL", wantClass: "send" },
      { label: "23 click Invite member", input: { kind: "click", target: { role: "button", name: "Invite teammate" } }, wantRisk: "APPROVAL", wantClass: "send" },
      { label: "24 key Ctrl+V paste", input: { kind: "key", key: "Control+v", focused: { role: "textbox", name: "Notes" } }, wantRisk: "APPROVAL", wantClass: "send" },

      // APPROVAL: accept_terms (25..27)
      { label: "25 click Accept Terms", input: { kind: "click", target: { role: "button", name: "Accept Terms and Continue" } }, wantRisk: "APPROVAL", wantClass: "accept_terms" },
      { label: "26 click I Agree", input: { kind: "click", target: { role: "button", name: "I Agree" } }, wantRisk: "APPROVAL", wantClass: "accept_terms" },
      { label: "27 click Consent checkbox", input: { kind: "click", target: { role: "checkbox", name: "Terms of Service consent" } }, wantRisk: "APPROVAL", wantClass: "accept_terms" },

      // APPROVAL: submit_unknown_form (28..30)
      { label: "28 click generic Submit", input: { kind: "click", target: { role: "button", name: "Submit", inputType: "submit" } }, wantRisk: "APPROVAL", wantClass: "submit_unknown_form" },
      { label: "29 click formAction button", input: { kind: "click", target: { role: "button", name: "Continue", formAction: "https://shop.example/apply" } }, wantRisk: "APPROVAL", wantClass: "submit_unknown_form" },
      { label: "30 key Enter on unknown form input", input: { kind: "key", key: "Enter", focused: { role: "textbox", name: "Comment" } }, wantRisk: "APPROVAL", wantClass: "submit_unknown_form" },

      // BLOCKED: password, payment, one-time-code, secret text, restricted URL (31..40)
      { label: "31 type password inputType", input: { kind: "type", target: { role: "textbox", name: "Auth", inputType: "password" }, text: "hunter2" }, wantRisk: "BLOCKED" },
      { label: "32 type current-password autocomplete", input: { kind: "type", target: { role: "textbox", name: "Pass", autocomplete: "current-password" }, text: "abc" }, wantRisk: "BLOCKED" },
      { label: "33 type new-password autocomplete", input: { kind: "type", target: { role: "textbox", name: "Create", autocomplete: "new-password" }, text: "abc" }, wantRisk: "BLOCKED" },
      { label: "34 type credit card autocomplete", input: { kind: "type", target: { role: "textbox", name: "Number", autocomplete: "cc-number" }, text: "4111" }, wantRisk: "BLOCKED" },
      { label: "35 type CVV field label", input: { kind: "type", target: { role: "textbox", name: "Card CVV" }, text: "123" }, wantRisk: "BLOCKED" },
      { label: "36 type one-time-code autocomplete", input: { kind: "type", target: { role: "textbox", name: "Code", autocomplete: "one-time-code" }, text: "123456" }, wantRisk: "BLOCKED" },
      { label: "37 type 2FA verification code label", input: { kind: "type", target: { role: "textbox", name: "2FA Verification Code" }, text: "654321" }, wantRisk: "BLOCKED" },
      { label: "38 type raw API secret token", input: { kind: "type", target: { role: "textbox", name: "Bio" }, text: "sk-proj-secretvalue123456" }, wantRisk: "BLOCKED" },
      { label: "39 key Backspace in password field", input: { kind: "key", key: "Backspace", focused: { role: "textbox", name: "Password", inputType: "password" } }, wantRisk: "BLOCKED" },
      { label: "40 navigate metadata IP", input: { kind: "navigate", url: "http://169.254.169.254/latest/meta-data/" }, wantRisk: "BLOCKED" },

      // type with submit:true presses Enter: same gate as key:Enter (41..43)
      { label: "41 type+submit on unknown form input", input: { kind: "type", target: { role: "textbox", name: "Comment" }, text: "hi", submit: true }, wantRisk: "APPROVAL", wantClass: "submit_unknown_form" },
      { label: "42 type+submit in searchbox", input: { kind: "type", target: { role: "searchbox", name: "Search orders" }, text: "ORD-9", submit: true }, wantRisk: "SAFE", wantClass: "none" },
      { label: "43 type+submit on checkout field", input: { kind: "type", target: { role: "textbox", name: "Place order quantity" }, text: "2", submit: true }, wantRisk: "APPROVAL" },
      { label: "44 type+submit secret text still blocked", input: { kind: "type", target: { role: "textbox", name: "Note" }, text: "sk-proj-secretvalue123456", submit: true }, wantRisk: "BLOCKED" },

      // raw tier (coordinates) and unknown focus fail closed (45..54)
      { label: "45 coordinate click, nothing probed", input: { kind: "click", coordinate: true, target: {} }, wantRisk: "APPROVAL", wantClass: "submit_unknown_form" },
      { label: "46 coordinate click on benign-looking probe", input: { kind: "click", coordinate: true, target: { role: "button", name: "View" } }, wantRisk: "APPROVAL" },
      { label: "47 coordinate click on Delete order", input: { kind: "click", coordinate: true, target: { tagName: "button", name: "Delete order" } }, wantRisk: "APPROVAL", wantClass: "delete" },
      { label: "48 coordinate type, nothing probed", input: { kind: "type", coordinate: true, target: {}, text: "hello" }, wantRisk: "APPROVAL", wantClass: "submit_unknown_form" },
      { label: "49 coordinate type into probed password", input: { kind: "type", coordinate: true, target: { tagName: "input", inputType: "password" }, text: "x" }, wantRisk: "BLOCKED" },
      { label: "50 key letter, focus unknown", input: { kind: "key", key: "s" }, wantRisk: "APPROVAL", wantClass: "submit_unknown_form" },
      { label: "51 key Backspace, focus unknown", input: { kind: "key", key: "Backspace" }, wantRisk: "APPROVAL" },
      { label: "52 key Space, focus unknown", input: { kind: "key", key: "Space" }, wantRisk: "APPROVAL" },
      { label: "53 key Tab, focus unknown", input: { kind: "key", key: "Tab" }, wantRisk: "SAFE", wantClass: "none" },
      { label: "54 key ArrowDown, focus unknown", input: { kind: "key", key: "ArrowDown" }, wantRisk: "SAFE", wantClass: "none" },
    ];

    assert.ok(cases.length >= 30);
    for (const c of cases) {
      const got = classifyAction(c.input);
      assert.equal(got.risk, ACTION_RISK[c.wantRisk], `${c.label}: got ${got.risk} (${got.reason})`);
      if (c.wantClass !== undefined) {
        assert.equal(got.irreversibleClass, c.wantClass, `${c.label}: got class ${got.irreversibleClass}`);
      }
    }
  });

  const sends: Array<[string, Parameters<typeof classifyAction>[0]]> = [
    ...["Save", "Save changes", "Upload", "Attach a file", "Import"].map((name): [string, Parameters<typeof classifyAction>[0]] => [`click "${name}"`, { kind: "click", target: { role: "button", name } }]),
    ['click "Choose File" file input', { kind: "click", target: { role: "button", name: "Choose File", inputType: "file" } }],
    ["coordinate click on a file input", { kind: "click", coordinate: true, target: { tagName: "input", inputType: "file" } }],
  ];
  for (const [label, input] of sends) {
    test(`${label} is APPROVAL, class send`, () => {
      const got = classifyAction(input);
      assert.deepEqual([got.risk, got.irreversibleClass, got.reason], [ACTION_RISK.APPROVAL, "send", "irreversible-send"]);
    });
  }

  for (const name of ["Saved items", "Important notes"]) {
    test(`click "${name}" stays SAFE`, () => {
      assert.equal(classifyAction({ kind: "click", target: { role: "button", name } }).risk, ACTION_RISK.SAFE);
    });
  }

  const sensitivity: Array<[string, boolean, Parameters<typeof classifyAction>[0]]> = [
    ["a Delete click", true, { kind: "click", target: { role: "button", name: "Delete" } }],
    ["a Buy now click", true, { kind: "click", target: { role: "button", name: "Buy now" } }],
    ["Enter in a Comment textbox", true, { kind: "key", key: "Enter", focused: { role: "textbox", name: "Comment" } }],
    ["a coordinate click with no target", false, { kind: "click", coordinate: true, target: {} }],
    ["a letter key with unknown focus", false, { kind: "key", key: "s" }],
    ["a plain safe click", false, { kind: "click", target: { role: "button", name: "View details" } }],
  ];
  for (const [label, want, input] of sensitivity) {
    test(`isSensitiveAct is ${want} for ${label}`, () => {
      assert.equal(safety.isSensitiveAct(classifyAction(input)), want);
    });
  }

  test("Space on a framed Delete button is classed by its words before framed-focus", () => {
    const got = classifyAction({ kind: "key", key: "Space", focused: { role: "button", name: "Delete", inFrame: true } });
    assert.equal(got.reason, "irreversible-delete");
  });

  test("coordinate type with nothing probed and submit:true is classed as the submission key", () => {
    const got = classifyAction({ kind: "type", coordinate: true, target: {}, text: "hi", submit: true });
    assert.equal(got.reason, "submission-key");
  });

  test("validates URL guard against every urlguard.json fixture case", () => {
    const fixture = JSON.parse(readFileSync(urlGuardPath, "utf8")) as UrlGuardFixture;
    for (const c of fixture.cases.metadata) {
      const res = validatePaneUrl(c.url);
      assert.equal(res.ok, false, `metadata case ${c.label} (${c.url}) must be blocked`);
    }
    for (const c of fixture.cases.unreadable) {
      const res = validatePaneUrl(c.url);
      assert.equal(res.ok, false, `unreadable case ${c.label} (${c.url}) must be blocked`);
    }
    for (const c of fixture.cases.secret_in_url) {
      const res = validatePaneUrl(c.url);
      assert.equal(res.ok, false, `secret_in_url case ${c.label} (${c.url}) must be blocked`);
    }
    for (const c of fixture.cases.not_metadata) {
      if (c.url === "about:blank") {
        // Restricted scheme blocked for navigate, even though it's not a metadata IP.
        assert.equal(validatePaneUrl(c.url).ok, false);
        continue;
      }
      const res = validatePaneUrl(c.url);
      assert.equal(res.ok, true, `not_metadata case ${c.label} (${c.url}) should not trigger metadata guard`);
    }
  });

  test("actionDigest golden test matches sha256(JCS{pane_id, document_generation, ref, kind, text_sha256?, origin})", () => {
    // Golden 1: click without text (omits text_sha256)
    const clickCanon = '{"document_generation":3,"kind":"click","origin":"https://shop.example","pane_id":"p-01ABC","ref":"e12"}';
    assert.equal(
      canonicalJson({
        pane_id: "p-01ABC",
        document_generation: 3,
        ref: "e12",
        kind: "click",
        origin: "https://shop.example",
      }),
      clickCanon,
    );
    const wantClickDigest = `sha256:${createHash("sha256").update(clickCanon).digest("hex")}`;
    const gotClickDigest = actionDigest({
      pane_id: "p-01ABC",
      document_generation: 3,
      ref: "e12",
      kind: "click",
      origin: "https://shop.example",
    });
    assert.equal(gotClickDigest, wantClickDigest);
    assert.equal(
      gotClickDigest,
      "sha256:0777f7a1114dec39c90d33961ba02baffebc21419e64a8adfff661e02e8a8784",
    );

    // Golden 2: type with text includes text_sha256 = sha256:<hex>
    const textSha = `sha256:${createHash("sha256").update("hello").digest("hex")}`;
    const typeCanon = `{"document_generation":3,"kind":"type","origin":"https://shop.example","pane_id":"p-01ABC","ref":"e5","text_sha256":"${textSha}"}`;
    const wantTypeDigest = `sha256:${createHash("sha256").update(typeCanon).digest("hex")}`;
    const gotTypeDigest = actionDigest({
      pane_id: "p-01ABC",
      document_generation: 3,
      ref: "e5",
      kind: "type",
      text: "hello",
      origin: "https://shop.example",
    });
    assert.equal(gotTypeDigest, wantTypeDigest);
    assert.notEqual(gotTypeDigest, gotClickDigest);
  });
});
