// Tests for the one secret-masking module (card t_aa1a14ce, v1.1.0 K2; docs/78-v110-design.md, docs/80 section 4 K2).
// Part 1 replays the three old copies' tests (agent-runtime helpers.test.ts "redaction (step 3)", memory redact.test.ts,
// mission learn.test.ts secretText) against this module. Part 2 is the ported Hermes cases (agent/redact.py,
// agent/redaction/exact_stream.py). Imported from index.test.ts (aux-sdk runs only that file).
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  REDACTED,
  SecretStreamScrubber,
  isSecretFieldName,
  maskSecret,
  redactCredentialShapes,
  redactExactValues,
  redactForFleet,
  redactSecrets,
  redactSensitiveText,
  secretField,
  secretText,
} from "./redact.ts";

describe("redact: old agent-runtime cases", () => {
  test("credential-looking strings are replaced", () => {
    const t = redactSecrets(
      "key sk-ant-abcdefgh12345678 and ghp_abcdefghijklmnop1234 token=hunter2secret Bearer abcdefghijklmnopqrst AKIAABCDEFGHIJKLMNOP",
    );
    assert.ok(!t.includes("sk-ant-abcdefgh"));
    assert.ok(!t.includes("ghp_abcdef"));
    assert.ok(!t.includes("hunter2secret"));
    assert.ok(!t.includes("abcdefghijklmnopqrst"));
    assert.ok(!t.includes("AKIAABCDEFGHIJKLMNOP"));
    assert.ok(t.includes(REDACTED));
    assert.equal(redactSecrets("plain words, path /tmp/x.txt, id 42"), "plain words, path /tmp/x.txt, id 42");
  });
});

describe("redact: old memory (fleet) cases", () => {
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
});

describe("redact: old mission (learn) cases", () => {
  test("secretText: tokens, JWTs, card numbers yes; words, sentences, short ids no", () => {
    assert.equal(secretText("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abc123def456"), true);
    assert.equal(secretText("4242 4242 4242 4242"), true);
    assert.equal(secretText("ghp_abcdefghijklmnopqrstuvwxyz0123456789"), true);
    assert.equal(secretText("show me the cloud layer please"), false);
    assert.equal(secretText("berlin"), false);
    assert.equal(secretText("1234"), false);
  });

  test("secretField: a sensitive flag or a secret word in the name", () => {
    assert.equal(secretField({ name: "Password" }), true);
    assert.equal(secretField({ name: "one-time code" }), true);
    assert.equal(secretField({ name: "x", sensitive: true }), true);
    assert.equal(secretField({ name: "City", role: "textbox" }), false);
  });
});

describe("redact: ported Hermes shapes", () => {
  test("numeric credential in JSON is masked; counts and ids stay", () => {
    const t = redactSensitiveText('{"user": "bob", "db_password": 98765432, "pin_token": 4242, "max_tokens": 100, "id": 7}');
    assert.ok(!t.includes("98765432"), t);
    assert.ok(!t.includes("4242"), t);
    assert.ok(t.includes('"max_tokens": 100'), t);
    assert.ok(t.includes('"id": 7'), t);
    assert.ok(t.includes('"user": "bob"'), t);
  });

  test("affixed JSON and ENV names are masked (DB_PASSWORD, sessionToken)", () => {
    const t = redactSensitiveText('{"DB_PASSWORD": "hunter2", "sessionToken": "abcd1234"} OPENAI_API_KEY=zzzzyyyyxxxx MAX_TOKENS=100');
    assert.ok(!t.includes("hunter2"), t);
    assert.ok(!t.includes("abcd1234"), t);
    assert.ok(!t.includes("zzzzyyyyxxxx"), t);
    assert.ok(t.includes("MAX_TOKENS=100"), t);
  });

  test("--api-key=value and --token value CLI flags keep the flag, lose the value", () => {
    const a = redactSensitiveText("tool --api-key=s3cr3tvalue99 --verbose");
    assert.equal(a, `tool --api-key=${REDACTED} --verbose`);
    const b = redactSensitiveText('login --password "two words" --token abcXYZ987 --token-count 5');
    assert.ok(!b.includes("two words"), b);
    assert.ok(!b.includes("abcXYZ987"), b);
    assert.ok(b.includes("--token-count 5"), b);
    assert.ok(b.includes("--password"), b);
    assert.equal(redactSensitiveText("docker login -p hunter2pass registry.example.test").includes("hunter2pass"), false);
  });

  test("URL userinfo and a bare token in userinfo are masked; a plain URL stays", () => {
    const t = redactSensitiveText("clone https://bob:hunter2pw@git.example.test/r.git and https://ghtokenvalue123456@github.com/x/y");
    assert.ok(!t.includes("hunter2pw"), t);
    assert.ok(!t.includes("ghtokenvalue123456"), t);
    assert.equal(redactSensitiveText("see https://example.test/docs?page=2"), "see https://example.test/docs?page=2");
    assert.ok(!redactSensitiveText("mongodb+srv://app:pa55word@cluster0.example.test/db").includes("pa55word"));
  });

  test("SendGrid, sk-, Slack app, HuggingFace and Telegram bot shapes", () => {
    const sg = "SG.abcdefghijklmnopqrstuv.ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefg";
    const shapes = [sg, "sk-abcdefghij1234567890", "sk-proj-AbCdEf0123456789xyz", "xapp-1-A0123456789-abcdefghijkl", "hf_abcdefghijklmnop12", "gsk_abcdefghijklmnop12"];
    for (const s of shapes) {
      const t = redactSensitiveText(`use ${s} now`);
      assert.equal(t, `use ${REDACTED} now`, s);
    }
    const bot = redactSensitiveText("bot 123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawz ok");
    assert.ok(!bot.includes("AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawz"), bot);
    assert.ok(bot.includes("123456789:"), "the bot id is kept, only the secret part is masked");
    assert.equal(redactSensitiveText("SG.config and task_list"), "SG.config and task_list");
  });

  test("exact vault values are masked wherever they appear, longest first", () => {
    const t = redactSensitiveText("the pass is plainword7 and plainword7x", { values: ["plainword7", "plainword7x"] });
    assert.equal(t, `the pass is ${REDACTED} and ${REDACTED}`);
    assert.equal(redactExactValues("abc", ["zz"]), "abc");
    assert.equal(redactCredentialShapes("abc plainword7", {}), "abc plainword7");
  });

  test("default text keeps git commit ids; the fleet pass masks long hex", () => {
    const sha = "da39a3ee5e6b4b0d3255bfef95601890afd80709";
    assert.equal(redactSecrets(`commit ${sha}`), `commit ${sha}`);
    assert.equal(redactForFleet(`commit ${sha}`).text, `commit ${REDACTED}`);
  });

  test("isSecretFieldName and maskSecret", () => {
    for (const k of ["api_key", "DB_PASSWORD", "sessionToken", "aws_secret_access_key", "privateKey", "client_secret"]) assert.equal(isSecretFieldName(k), true, k);
    for (const k of ["max_tokens", "token_count", "public_key", "key", "password_policy", "name"]) assert.equal(isSecretFieldName(k), false, k);
    assert.equal(maskSecret("sk-proj-1234567890abcd"), "sk-p...abcd");
    assert.equal(maskSecret("short"), "***");
    assert.equal(maskSecret(""), "");
  });
});

describe("redact: stream form", () => {
  test("a vault value split across two chunks is masked", () => {
    const s = new SecretStreamScrubber({ values: ["Vault-Value-42xyz"] });
    let out = s.feed("line one Vault-Va");
    assert.ok(!out.includes("Vault-Va"), "the partial value is held back");
    out += s.feed("lue-42xyz tail\n");
    out += s.flush();
    assert.equal(out, `line one ${REDACTED} tail\n`);
  });

  test("an sk- key split across two chunks is masked", () => {
    const s = new SecretStreamScrubber();
    const out = s.feed("export key sk-ant-abcd") + s.feed("efgh12345678 done\nnext line\n") + s.flush();
    assert.ok(!out.includes("efgh12345678"), out);
    assert.ok(!out.includes("sk-ant-abcd"), out);
    assert.ok(out.endsWith("done\nnext line\n"), out);
  });

  test("a private key block split over chunks is masked; plain text passes through whole", () => {
    const s = new SecretStreamScrubber();
    const out = s.feed("a\n-----BEGIN RSA PRIVATE KEY-----\nMIIab") + s.feed("cdef\n-----END RSA PRIVATE KEY-----\nb\n") + s.flush();
    assert.equal(out, `a\n${REDACTED}\nb\n`);
    const p = new SecretStreamScrubber();
    assert.equal(p.feed("hello\nwor") + p.feed("ld\n") + p.flush(), "hello\nworld\n");
  });

  test("only the partial line is held; a complete line is released at once", () => {
    const s = new SecretStreamScrubber({ values: ["zzSecretValue"] });
    assert.equal(s.feed("done\npartial"), "done\n");
    assert.equal(s.heldBack(), "partial");
    assert.equal(s.flush(), "partial");
  });
});
