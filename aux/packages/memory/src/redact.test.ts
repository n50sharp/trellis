import { test } from "node:test";
import assert from "node:assert/strict";
import { redactForFleet } from "./redact.ts";

const SECRETS = [
  "sk-ant-abcdef1234567890abcdef", "sk-proj-ZZZZ1111AAAA2222", "ghp_abcdefghijklmnop1234", "github_pat_abcdefghijklmnop1234",
  "xoxb-1234567890-abcdefghij", "AKIAABCDEFGHIJKLMNOP", "AIzaSyA1234567890abcdefghijklmnopqrstuv",
  "eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4",
  "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\ndef\n-----END RSA PRIVATE KEY-----",
  "Bearer abcdefghijklmnop1234", "https://user:hunter2pw@example.test/repo.git", "postgres://admin:s3cr3tpass@db.example.test/x",
  "api_key=abcd1234efgh", "password: correcthorse", "token=\"tok_12345678\"", "client_secret = zzzzzzzz9999",
  "da39a3ee5e6b4b0d3255bfef95601890afd80709", "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2Nzg5YWJj",
  "pwd=letmein99", "access_key=AAAA-BBBB-CCCC",
];

test("20 secrets are fully removed", () => {
  for (const s of SECRETS) {
    const r = redactForFleet(`note ${s} end`);
    assert.ok(r.redactions >= 1, s);
    for (const frag of s.split(/[=: \n"]+/).filter((f) => f.length >= 8 && !/^(BEGIN|PRIVATE|api_key|client_secret|access_key|password|Bearer)/.test(f))) {
      assert.ok(!r.text.includes(frag), `${s} leaked ${frag}`);
    }
    assert.match(r.text, /^note .*end$/s);
  }
  assert.equal(SECRETS.length, 20);
});

test("plain text untouched; policy patterns apply", () => {
  assert.deepEqual(redactForFleet("use pnpm for the aux workspace"), { text: "use pnpm for the aux workspace", redactions: 0 });
  const r = redactForFleet("ticket ACME-4411 is blocked", ["ACME-\\d+"]);
  assert.equal(r.text, "ticket [REDACTED] is blocked");
});
