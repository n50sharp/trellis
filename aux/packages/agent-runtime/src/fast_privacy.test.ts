// R76 fast-decision privacy gate tests (card jevcore step 5). Ported from hermes-jev privacy.py (MIT, Steve Darlow).
import assert from "node:assert/strict";
import { test } from "node:test";
import { gateStrings, isSensitive, luhn, normalize, redact } from "./fast_privacy.ts";

const SECRETS: Record<string, string> = {
  openai_key: "use sk-proj-abcdefghijklmnop1234567890 for the call",
  anthropic_key: "key sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWx",
  github_token: "token ghp_abcdefghijklmnopqrstuvwxyz0123456789",
  github_fine: "github_pat_11ABCDEFG0abcdefghijklmnopqrstuvwxyz",
  slack_token: "slack xoxb-1234567890-abcdefghij",
  aws_access: "id AKIAIOSFODNN7EXAMPLE",
  aws_secret_env: "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  google_key: "AIzaSyA-abcdefghijklmnopqrstuvwxyz012345",
  jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
  private_key: "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----",
  password_in_url: "clone https://deploy:hunter2pass@git.example.com/repo.git",
  db_url: "postgres://admin:s3cr3tpw@db.internal:5432/app",
  password_word: "the password is correct horse",
  bearer: "Authorization: Bearer abcdef1234567890abcdef",
  card_plain: "pay with 4111 1111 1111 1111 today",
  card_dashed: "card 5500-0000-0000-0004",
  env_token: "GITHUB_TOKEN=abc123def456",
  api_key_kv: "api_key: zzzz1234zzzz",
  cvv: "cvv 123 on the back",
  ssn: "ssn 123-45-6789",
  session_cookie: "session cookie: abcdef",
  data_image: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA",
  long_random: "token-like Zk3Qm9Xv2Lp8Rt4Wy7Nb1Cd5Fg6Hj0Ks9Aa3Bb",
};

test("20+ secret formats are all sensitive (no call at all)", () => {
  assert.ok(Object.keys(SECRETS).length >= 20);
  for (const [name, text] of Object.entries(SECRETS)) {
    assert.equal(isSensitive(text), true, `${name} must be sensitive`);
    assert.equal(gateStrings([text]).ok, false, `${name} must fail the gate`);
  }
});

test("plain skill names and descriptions pass the gate untouched", () => {
  const g = gateStrings(["open-invoice-queue", "Opens the invoice queue and lists unpaid items", "check the build"]);
  assert.equal(g.ok, true);
});

test("redact masks emails, phones, Luhn cards and long random tokens", () => {
  assert.equal(redact("mail bob@example.com now"), "mail [email] now");
  assert.match(redact("call 415-555-0134 now"), /\[phone\]/);
  assert.match(redact("call +44 20 7946 0958 now"), /\[phone\]/);
  assert.match(redact("card 4111 1111 1111 1111 ok"), /\[card\]/);
  assert.equal(redact("order 1234567890123456 ok"), "order 1234567890123456 ok", "non-Luhn order number stays");
  assert.match(redact("x Zk3Qm9Xv2Lp8Rt4Wy7Nb1Cd5Fg6Hj0Ks9Aa3Bb y"), /\[secret\]/);
  assert.match(redact("sha " + "a".repeat(40)), /\[hex\]/);
  assert.equal(redact("track 1Z999AA10123456784"), "track 1Z999AA10123456784");
});

test("redact truncates to the limit and keeps both ends", () => {
  const out = redact("a ".repeat(5000), 100);
  assert.ok(out.length < 120);
  assert.match(out, /\[…\]/);
});

test("luhn and normalize", () => {
  assert.equal(luhn("4111111111111111"), true);
  assert.equal(luhn("4111111111111112"), false);
  assert.equal(normalize("pass​word"), "password");
  assert.equal(isSensitive("pass​word"), true, "an invisible character does not dodge the gate");
});

test("gateStrings returns the redacted copies in order", () => {
  const g = gateStrings(["mail bob@example.com", "plain"]);
  assert.equal(g.ok, true);
  if (g.ok) assert.deepEqual(g.texts, ["mail [email]", "plain"]);
});
