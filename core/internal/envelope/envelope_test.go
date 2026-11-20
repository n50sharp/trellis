// Tests for docs/spec/03-architecture.md section 8.3 and docs/spec/05-design.md section 7.1.
package envelope

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

func mustKeyPair(t *testing.T) (ed25519.PublicKey, ed25519.PrivateKey) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	return pub, priv
}

func baseTime() time.Time {
	return time.Date(2026, 11, 20, 9, 12, 3, 120_000_000, time.UTC)
}

func testPins(sender string, pub ed25519.PublicKey) Pins {
	return Pins{
		Realm:    "realm-01",
		MinEpoch: 7,
		Senders: map[string]ed25519.PublicKey{
			sender: pub,
		},
		KnownKinds: map[string]bool{
			"task.assign":   true,
			"task.result":   true,
			"policy.push":   true,
			"sys.estop":     true,
			"release.stage": true,
		},
		PrivilegedKinds: map[string]bool{
			"policy.push":   true,
			"sys.estop":     true,
			"release.stage": true,
		},
	}
}

func validEnvelope(now time.Time) Envelope {
	return Envelope{
		V:       1,
		Realm:   "realm-01",
		Epoch:   7,
		MsgID:   NewULID(),
		Sender:  "m-01J00000000000000000000001",
		Seq:     42,
		TS:      now.UTC().Format("2006-01-02T15:04:05.000Z"),
		Kind:    "task.assign",
		Origin:  OriginAux,
		CorrID:  "req-99",
		TTLS:    60,
		Payload: json.RawMessage(`{"task_id":"01J00000000000000000000099","skills":["go","ts"]}`),
	}
}

func TestCanonical(t *testing.T) {
	in1 := map[string]any{
		"z": 1,
		"a": map[string]any{
			"d": "hello",
			"b": true,
		},
	}
	raw2 := []byte("{\n  \"a\" : { \"b\": true, \"d\": \"hello\" },\t\"z\": 1\n}")

	c1, err := Canonical(in1)
	if err != nil {
		t.Fatalf("Canonical(in1): %v", err)
	}
	c2, err := Canonical(raw2)
	if err != nil {
		t.Fatalf("Canonical(raw2): %v", err)
	}
	want := `{"a":{"b":true,"d":"hello"},"z":1}`
	if string(c1) != want {
		t.Fatalf("Canonical(in1) = %s, want %s", c1, want)
	}
	if string(c2) != want {
		t.Fatalf("Canonical(raw2) = %s, want %s", c2, want)
	}

	if _, err := Canonical([]byte(`{invalid json`)); err == nil {
		t.Fatalf("expected error for invalid JSON")
	}
}

func TestULIDMonotonic(t *testing.T) {
	gen := NewULIDGen(rand.Reader)
	now := baseTime()

	var prev string
	for i := 0; i < 100; i++ {
		id, err := gen.Next(now)
		if err != nil {
			t.Fatalf("gen.Next(%d): %v", i, err)
		}
		if len(id) != 26 {
			t.Fatalf("len(id) = %d, want 26 (%q)", len(id), id)
		}
		if !IsValidULID(id) {
			t.Fatalf("IsValidULID(%q) = false", id)
		}
		if prev != "" && !(prev < id) {
			t.Fatalf("ULID not strictly monotonic within same ms: prev=%q >= cur=%q", prev, id)
		}
		prev = id
	}

	later, err := gen.Next(now.Add(10 * time.Millisecond))
	if err != nil {
		t.Fatalf("gen.Next(later): %v", err)
	}
	if !(prev < later) {
		t.Fatalf("ULID across advancing ms not monotonic: prev=%q >= later=%q", prev, later)
	}
}

func TestSealOpenRoundTrip(t *testing.T) {
	pub, priv := mustKeyPair(t)
	now := baseTime()
	env := validEnvelope(now)
	pins := testPins(env.Sender, pub)

	sealed, err := Seal(env, priv)
	if err != nil {
		t.Fatalf("Seal: %v", err)
	}
	if sealed.Sig == "" {
		t.Fatalf("expected non-empty signature")
	}

	raw, err := json.Marshal(sealed)
	if err != nil {
		t.Fatalf("Marshal: %v", err)
	}

	opened, err := Open(raw, pins, now.Add(10*time.Second))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if opened.MsgID != env.MsgID || opened.Realm != env.Realm || opened.Epoch != env.Epoch ||
		opened.Sender != env.Sender || opened.Seq != env.Seq || opened.Kind != env.Kind ||
		opened.Origin != env.Origin || opened.CorrID != env.CorrID || opened.TTLS != env.TTLS ||
		opened.Sig != sealed.Sig {
		t.Fatalf("opened envelope mismatch: got %+v, want %+v", opened, sealed)
	}
	if string(opened.Payload) != string(sealed.Payload) {
		t.Fatalf("payload mismatch: got %s, want %s", opened.Payload, sealed.Payload)
	}

	// Also verify round trip with PayloadRef and privileged kind with origin "core".
	envRef := Envelope{
		V:      1,
		Realm:  "realm-01",
		Epoch:  8,
		MsgID:  NewULID(),
		Sender: env.Sender,
		Seq:    43,
		TS:     now.UTC().Format("2006-01-02T15:04:05.000Z"),
		Kind:   "release.stage",
		Origin: OriginCore,
		PayloadRef: &PayloadRef{
			Obj:    "TRELLIS_BUNDLES/aux/bundle@sha256:abcd",
			SHA256: "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
			Size:   4096,
		},
	}
	sealedRef, err := Seal(envRef, priv)
	if err != nil {
		t.Fatalf("Seal(envRef): %v", err)
	}
	rawRef, err := json.Marshal(sealedRef)
	if err != nil {
		t.Fatalf("Marshal(sealedRef): %v", err)
	}
	openedRef, err := Open(rawRef, pins, now)
	if err != nil {
		t.Fatalf("Open(rawRef): %v", err)
	}
	if openedRef.PayloadRef == nil || *openedRef.PayloadRef != *envRef.PayloadRef {
		t.Fatalf("PayloadRef mismatch: got %+v, want %+v", openedRef.PayloadRef, envRef.PayloadRef)
	}
}

func TestOpenRejectUnknownVMajor(t *testing.T) {
	pub, priv := mustKeyPair(t)
	now := baseTime()
	env := validEnvelope(now)
	env.V = 2
	pins := testPins(env.Sender, pub)

	sealed, err := Seal(env, priv)
	if err != nil {
		t.Fatalf("Seal: %v", err)
	}
	raw, _ := json.Marshal(sealed)

	_, err = Open(raw, pins, now)
	if !errors.Is(err, ErrUnknownVersion) {
		t.Fatalf("expected ErrUnknownVersion, got %v", err)
	}
	assertErrorCode(t, err, CodeBadRequest)
}

func TestOpenRejectWrongRealm(t *testing.T) {
	pub, priv := mustKeyPair(t)
	now := baseTime()
	env := validEnvelope(now)
	env.Realm = "foreign-realm"
	pins := testPins(env.Sender, pub)

	sealed, err := Seal(env, priv)
	if err != nil {
		t.Fatalf("Seal: %v", err)
	}
	raw, _ := json.Marshal(sealed)

	_, err = Open(raw, pins, now)
	if !errors.Is(err, ErrWrongRealm) {
		t.Fatalf("expected ErrWrongRealm, got %v", err)
	}
	assertErrorCode(t, err, CodeStaleEpoch)
}

func TestOpenRejectLowerEpoch(t *testing.T) {
	pub, priv := mustKeyPair(t)
	now := baseTime()
	env := validEnvelope(now)
	env.Epoch = 6 // pins.MinEpoch is 7
	pins := testPins(env.Sender, pub)

	sealed, err := Seal(env, priv)
	if err != nil {
		t.Fatalf("Seal: %v", err)
	}
	raw, _ := json.Marshal(sealed)

	_, err = Open(raw, pins, now)
	if !errors.Is(err, ErrLowerEpoch) {
		t.Fatalf("expected ErrLowerEpoch, got %v", err)
	}
	assertErrorCode(t, err, CodeStaleEpoch)
}

func TestOpenRejectBadSignature(t *testing.T) {
	pub, _ := mustKeyPair(t)
	_, wrongPriv := mustKeyPair(t)
	now := baseTime()
	env := validEnvelope(now)
	pins := testPins(env.Sender, pub)

	sealed, err := Seal(env, wrongPriv)
	if err != nil {
		t.Fatalf("Seal: %v", err)
	}
	raw, _ := json.Marshal(sealed)

	_, err = Open(raw, pins, now)
	if !errors.Is(err, ErrBadSignature) {
		t.Fatalf("expected ErrBadSignature, got %v", err)
	}
	assertErrorCode(t, err, CodeBadSignature)
}

func TestOpenRejectUnpinnedSender(t *testing.T) {
	pub, priv := mustKeyPair(t)
	now := baseTime()
	env := validEnvelope(now)
	pins := testPins("m-other-pinned-node", pub)

	sealed, err := Seal(env, priv)
	if err != nil {
		t.Fatalf("Seal: %v", err)
	}
	raw, _ := json.Marshal(sealed)

	_, err = Open(raw, pins, now)
	if !errors.Is(err, ErrUnpinnedSender) {
		t.Fatalf("expected ErrUnpinnedSender, got %v", err)
	}
	assertErrorCode(t, err, CodeUnauthenticated)
}

func TestOpenRejectExpiredTTL(t *testing.T) {
	pub, priv := mustKeyPair(t)
	now := baseTime()
	env := validEnvelope(now)
	env.TTLS = 30
	pins := testPins(env.Sender, pub)

	sealed, err := Seal(env, priv)
	if err != nil {
		t.Fatalf("Seal: %v", err)
	}
	raw, _ := json.Marshal(sealed)

	_, err = Open(raw, pins, now.Add(31*time.Second))
	if !errors.Is(err, ErrExpiredTTL) {
		t.Fatalf("expected ErrExpiredTTL, got %v", err)
	}
	assertErrorCode(t, err, CodeExpired)
}

func TestOpenRejectUnknownKind(t *testing.T) {
	pub, priv := mustKeyPair(t)
	now := baseTime()
	env := validEnvelope(now)
	env.Kind = "unknown.custom.kind"
	pins := testPins(env.Sender, pub)

	sealed, err := Seal(env, priv)
	if err != nil {
		t.Fatalf("Seal: %v", err)
	}
	raw, _ := json.Marshal(sealed)

	_, err = Open(raw, pins, now)
	if !errors.Is(err, ErrUnknownKind) {
		t.Fatalf("expected ErrUnknownKind, got %v", err)
	}
	assertErrorCode(t, err, CodeBadRequest)
}

func TestOpenRejectPrivilegedKindWithOriginAux(t *testing.T) {
	pub, priv := mustKeyPair(t)
	now := baseTime()
	env := validEnvelope(now)
	env.Kind = "policy.push"
	env.Origin = OriginAux
	pins := testPins(env.Sender, pub)

	sealed, err := Seal(env, priv)
	if err != nil {
		t.Fatalf("Seal: %v", err)
	}
	raw, _ := json.Marshal(sealed)

	_, err = Open(raw, pins, now)
	if !errors.Is(err, ErrPrivilegedKind) {
		t.Fatalf("expected ErrPrivilegedKind, got %v", err)
	}
	assertErrorCode(t, err, CodeForbidden)
}

func TestOpenSingleByteFlipFails(t *testing.T) {
	pub, priv := mustKeyPair(t)
	now := baseTime()
	env := validEnvelope(now)
	pins := testPins(env.Sender, pub)

	sealed, err := Seal(env, priv)
	if err != nil {
		t.Fatalf("Seal: %v", err)
	}
	raw, err := json.Marshal(sealed)
	if err != nil {
		t.Fatalf("Marshal: %v", err)
	}

	for i := 0; i < len(raw); i++ {
		for _, mask := range []byte{0x01, 0x20, 0xFF} {
			mutated := make([]byte, len(raw))
			copy(mutated, raw)
			mutated[i] ^= mask
			if _, err := Open(mutated, pins, now); err == nil {
				t.Fatalf("Open succeeded after flipping byte %d (orig=%q, mask=0x%02x): %s", i, raw[i], mask, mutated)
			}
		}
	}
}

func TestOpenKeyOrderAndWhitespaceDoNotMatter(t *testing.T) {
	pub, priv := mustKeyPair(t)
	now := baseTime()
	env := validEnvelope(now)
	env.Payload = json.RawMessage(`{"alpha":1,"beta":{"inner_b":2,"inner_a":1}}`)
	pins := testPins(env.Sender, pub)

	sealed, err := Seal(env, priv)
	if err != nil {
		t.Fatalf("Seal: %v", err)
	}

	// Construct raw JSON with reversed key ordering at both top level and nested payload, plus lots of whitespace.
	reordered := "{\n\t" +
		`"sig" : ` + mustJSON(t, sealed.Sig) + ",\n\t" +
		`"ttl_s" : 60 ,` + "\n\t" +
		`"payload" : {` + "\n\t\t" +
		`"beta" : { "inner_b" : 2 , "inner_a" : 1 } ,` + "\n\t\t" +
		`"alpha" : 1` + "\n\t" +
		`},` + "\n\t" +
		`"corr_id" : ` + mustJSON(t, sealed.CorrID) + ",\n\t" +
		`"origin" : ` + mustJSON(t, sealed.Origin) + ",\n\t" +
		`"kind" : ` + mustJSON(t, sealed.Kind) + ",\n\t" +
		`"ts" : ` + mustJSON(t, sealed.TS) + ",\n\t" +
		`"seq" : 42 ,` + "\n\t" +
		`"sender" : ` + mustJSON(t, sealed.Sender) + ",\n\t" +
		`"msg_id" : ` + mustJSON(t, sealed.MsgID) + ",\n\t" +
		`"epoch" : 7 ,` + "\n\t" +
		`"realm" : ` + mustJSON(t, sealed.Realm) + ",\n\t" +
		`"v" : 1` + "\n" +
		"}\n"

	opened, err := Open([]byte(reordered), pins, now)
	if err != nil {
		t.Fatalf("Open on reordered/whitespace JSON failed: %v", err)
	}
	if opened.MsgID != sealed.MsgID || opened.Sig != sealed.Sig {
		t.Fatalf("opened mismatch: got %+v, want %+v", opened, sealed)
	}
}

func TestArtifactSignAndVerify(t *testing.T) {
	ownerPub, ownerPriv := mustKeyPair(t)
	realmPub, realmPriv := mustKeyPair(t)
	minionPub, minionPriv := mustKeyPair(t)

	now := baseTime()
	artifact := []byte("trellisd binary payload bytes for windows-amd64")

	trust := ArtifactTrust{
		Keys: map[string]ed25519.PublicKey{
			"owner-release-2026": ownerPub,
			"realm-key-2026":     realmPub,
			"minion-key-01":      minionPub,
		},
		AllowedSigners: map[string][]string{
			"core":     {"owner-release-2026"},
			"platform": {"owner-release-2026"},
			"policy":   {"realm-key-2026"},
			"t1":       {"realm-key-2026"},
			"gatepack": {"owner-release-2026", "realm-key-2026"},
		},
	}

	meta := ArtifactSig{
		V:       1,
		Kind:    "core",
		Name:    "trellisd-windows-amd64",
		Version: "0.3.1",
		MinCore: "0.3.0",
		Expires: now.Add(24 * time.Hour).UTC().Format(time.RFC3339),
	}

	signed, err := SignArtifact(meta, artifact, "owner-release-2026", ownerPriv)
	if err != nil {
		t.Fatalf("SignArtifact: %v", err)
	}
	if !strings.HasPrefix(signed.SHA256, "sha256:") {
		t.Fatalf("expected sha256: prefix, got %q", signed.SHA256)
	}
	if signed.Size != int64(len(artifact)) {
		t.Fatalf("size = %d, want %d", signed.Size, len(artifact))
	}
	if len(signed.Signers) != 1 || signed.Signers[0].KeyID != "owner-release-2026" {
		t.Fatalf("unexpected signers: %+v", signed.Signers)
	}

	sigBytes, err := json.Marshal(signed)
	if err != nil {
		t.Fatalf("Marshal(signed): %v", err)
	}

	verified, err := VerifyArtifact(sigBytes, artifact, trust, now)
	if err != nil {
		t.Fatalf("VerifyArtifact: %v", err)
	}
	if verified.Name != meta.Name || verified.SHA256 != signed.SHA256 {
		t.Fatalf("verified mismatch: %+v", verified)
	}

	// 1. Tampered artifact bytes -> sha256 check fails (same size)
	tamperedSameSize := append([]byte(nil), artifact...)
	tamperedSameSize[0] ^= 0xFF
	if _, err := VerifyArtifact(sigBytes, tamperedSameSize, trust, now); !errors.Is(err, ErrArtifactHashMismatch) {
		t.Fatalf("expected ErrArtifactHashMismatch, got %v", err)
	}

	// 2. Truncated artifact bytes -> size check fails
	if _, err := VerifyArtifact(sigBytes, artifact[:len(artifact)-1], trust, now); !errors.Is(err, ErrArtifactSizeMismatch) {
		t.Fatalf("expected ErrArtifactSizeMismatch, got %v", err)
	}

	// 3. Expired artifact signature -> expiry check fails
	if _, err := VerifyArtifact(sigBytes, artifact, trust, now.Add(48*time.Hour)); !errors.Is(err, ErrArtifactExpired) {
		t.Fatalf("expected ErrArtifactExpired, got %v", err)
	}

	// 4. Signer key_id not in allowed set for kind (e.g. realm key signing "core", or minion key signing "gatepack")
	badCore, err := SignArtifact(meta, artifact, "realm-key-2026", realmPriv)
	if err != nil {
		t.Fatalf("SignArtifact(badCore): %v", err)
	}
	badCoreBytes, _ := json.Marshal(badCore)
	if _, err := VerifyArtifact(badCoreBytes, artifact, trust, now); !errors.Is(err, ErrDisallowedSigner) {
		t.Fatalf("expected ErrDisallowedSigner for realm key on core, got %v", err)
	}

	gpMeta := meta
	gpMeta.Kind = "gatepack"
	badGP, err := SignArtifact(gpMeta, artifact, "minion-key-01", minionPriv)
	if err != nil {
		t.Fatalf("SignArtifact(badGP): %v", err)
	}
	badGPBytes, _ := json.Marshal(badGP)
	if _, err := VerifyArtifact(badGPBytes, artifact, trust, now); !errors.Is(err, ErrDisallowedSigner) {
		t.Fatalf("expected ErrDisallowedSigner for minion key on gatepack, got %v", err)
	}

	// 5. Tampered metadata in sig.json -> signature check fails
	tamperedSig := signed
	tamperedSig.Version = "0.3.2"
	tamperedSigBytes, _ := json.Marshal(tamperedSig)
	if _, err := VerifyArtifact(tamperedSigBytes, artifact, trust, now); !errors.Is(err, ErrBadSignature) {
		t.Fatalf("expected ErrBadSignature for tampered version, got %v", err)
	}
}

func mustJSON(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("mustJSON: %v", err)
	}
	return string(b)
}

func assertErrorCode(t *testing.T, err error, wantCode string) {
	t.Helper()
	var envErr *Error
	if !errors.As(err, &envErr) {
		t.Fatalf("expected *envelope.Error, got %T (%v)", err, err)
	}
	if envErr.Code != wantCode {
		t.Fatalf("error code = %q, want %q (err: %v)", envErr.Code, wantCode, err)
	}
}
