package cred

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
)

var t0 = time.Date(2026, 11, 22, 10, 0, 0, 0, time.UTC)

func key(t *testing.T) ed25519.PrivateKey {
	t.Helper()
	_, k, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return k
}

func codeOf(err error) string {
	var e *errs.Error
	if errors.As(err, &e) {
		return e.Code
	}
	return ""
}

func fields() Credential {
	return Credential{NodeID: "m_1", TailnetKey: "nodekey:ab", NodePub: "00ff", Scopes: []string{"view", "pause_kill"},
		Realm: "r_1", Epoch: 3, IssuedAt: t0}
}

func TestIssueVerify(t *testing.T) {
	k := key(t)
	c, tok, err := Issue(k, fields(), time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(tok, "tc1.") || strings.Count(tok, ".") != 2 {
		t.Fatalf("token %q", tok)
	}
	if c.V != 1 || !c.Expires.Equal(t0.Add(time.Hour)) || len(c.Sig) != ed25519.SignatureSize {
		t.Fatalf("cred %+v", c)
	}
	got, err := Verify(tok, k.Public().(ed25519.PublicKey), t0.Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if got.NodeID != "m_1" || got.Epoch != 3 || strings.Join(got.Scopes, ",") != "view,pause_kill" {
		t.Fatalf("got %+v", got)
	}
	if Token(got) != tok {
		t.Fatal("Token round trip differs")
	}
	// The object form (cred.renew.reply, cred.json) verifies too and matches the schema field names.
	b, _ := json.Marshal(c)
	for _, f := range []string{"v", "node_id", "tailnet_key", "node_pub", "scopes", "realm", "epoch", "issued_at", "expires", "sig"} {
		if !strings.Contains(string(b), `"`+f+`":`) {
			t.Fatalf("json lacks %s: %s", f, b)
		}
	}
	var back Credential
	if err := json.Unmarshal(b, &back); err != nil {
		t.Fatal(err)
	}
	if err := VerifyCred(back, k.Public().(ed25519.PublicKey), t0); err != nil {
		t.Fatal(err)
	}
}

func TestTamperedFields(t *testing.T) {
	k := key(t)
	pub := k.Public().(ed25519.PublicKey)
	_, tok, err := Issue(k, fields(), time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.Split(tok, ".")
	raw, _ := base64.RawURLEncoding.DecodeString(parts[1])
	edits := map[string]func(m map[string]any){
		"node_id":     func(m map[string]any) { m["node_id"] = "m_2" },
		"tailnet_key": func(m map[string]any) { m["tailnet_key"] = "nodekey:cd" },
		"node_pub":    func(m map[string]any) { m["node_pub"] = "00fe" },
		"scopes":      func(m map[string]any) { m["scopes"] = []string{"view", "pause_kill", "work"} },
		"realm":       func(m map[string]any) { m["realm"] = "r_2" },
		"epoch":       func(m map[string]any) { m["epoch"] = 4 },
		"issued_at":   func(m map[string]any) { m["issued_at"] = "2026-11-22T10:00:01Z" },
		"expires":     func(m map[string]any) { m["expires"] = "2026-11-23T10:00:00Z" },
		"v":           func(m map[string]any) { m["v"] = 2 },
	}
	for name, edit := range edits {
		var m map[string]any
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatal(err)
		}
		edit(m)
		b, _ := json.Marshal(m)
		bad := "tc1." + base64.RawURLEncoding.EncodeToString(b) + "." + parts[2]
		if _, err := Verify(bad, pub, t0); codeOf(err) != errs.E_BAD_SIGNATURE {
			t.Fatalf("%s: want E_BAD_SIGNATURE, got %v", name, err)
		}
	}
	// A flipped signature byte, the wrong realm key, and malformed tokens.
	sig, _ := base64.RawURLEncoding.DecodeString(parts[2])
	sig[0] ^= 1
	if _, err := Verify(parts[0]+"."+parts[1]+"."+base64.RawURLEncoding.EncodeToString(sig), pub, t0); codeOf(err) != errs.E_BAD_SIGNATURE {
		t.Fatalf("flipped sig: %v", err)
	}
	if _, err := Verify(tok, key(t).Public().(ed25519.PublicKey), t0); codeOf(err) != errs.E_BAD_SIGNATURE {
		t.Fatalf("wrong realm key: %v", err)
	}
	dup := `{"epoch":3,"expires":"2026-11-22T11:00:00Z","issued_at":"2026-11-22T10:00:00Z","node_id":"m_1",` +
		`"node_pub":"00ff","realm":"r_1","scopes":["work"],"scopes":["view","pause_kill"],"tailnet_key":"nodekey:ab","v":1}`
	for _, bad := range []string{"", "tc1", "tc2." + parts[1] + "." + parts[2], "tc1.!!." + parts[2], tok + ".x",
		"tc1." + base64.RawURLEncoding.EncodeToString([]byte(`{"v":1,"x":1}`)) + "." + parts[2],
		"tc1." + base64.RawURLEncoding.EncodeToString([]byte(dup)) + "." + parts[2]} {
		if _, err := Verify(bad, pub, t0); codeOf(err) != errs.E_BAD_REQUEST && codeOf(err) != errs.E_BAD_SIGNATURE {
			t.Fatalf("%q: %v", bad, err)
		}
	}
	if _, err := Verify("tc1.e30", pub, t0); codeOf(err) != errs.E_BAD_REQUEST {
		t.Fatalf("two parts: %v", err)
	}
}

func TestExpirySkewAndRenew(t *testing.T) {
	k := key(t)
	pub := k.Public().(ed25519.PublicKey)
	c, tok, err := Issue(k, fields(), 2*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	exp := t0.Add(2 * time.Minute)
	if _, err := Verify(tok, pub, exp.Add(Skew)); err != nil {
		t.Fatalf("within skew: %v", err)
	}
	if _, err := Verify(tok, pub, exp.Add(Skew+time.Second)); codeOf(err) != errs.E_EXPIRED {
		t.Fatalf("after skew: %v", err)
	}
	if _, err := Verify(tok, pub, t0.Add(-Skew)); err != nil {
		t.Fatalf("early within skew: %v", err)
	}
	if _, err := Verify(tok, pub, t0.Add(-Skew-time.Second)); codeOf(err) != errs.E_BAD_REQUEST {
		t.Fatalf("issued in the future: %v", err)
	}
	if got := RenewAt(c); !got.Equal(t0.Add(time.Minute)) {
		t.Fatalf("renew at %v", got)
	}
	if _, _, err := Issue(nil, fields(), time.Hour); codeOf(err) != errs.E_BAD_REQUEST {
		t.Fatalf("nil signer: %v", err)
	}
	if _, _, err := Issue(k, fields(), 0); codeOf(err) != errs.E_BAD_REQUEST {
		t.Fatalf("zero ttl: %v", err)
	}
	f := fields()
	f.IssuedAt = time.Time{}
	f.Scopes = nil
	c2, _, err := Issue(k, f, time.Hour)
	if err != nil || time.Since(c2.IssuedAt) > time.Minute || c2.IssuedAt.Nanosecond() != 0 || c2.Scopes == nil {
		t.Fatalf("default issued_at/scopes %v %v %v", c2.IssuedAt, c2.Scopes, err)
	}
}
