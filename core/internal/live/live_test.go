package live_test

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"testing"

	"trellis.dev/core/internal/envelope"
	"trellis.dev/core/internal/live"
)

func sha256Tag(b []byte) string {
	s := sha256.Sum256(b)
	return "sha256:" + hex.EncodeToString(s[:])
}

func makeHeader(realm string, epoch int64, sender, kind, origin, pane string, seq int64, body []byte) live.Header {
	return live.Header{
		V:          1,
		Realm:      realm,
		Epoch:      epoch,
		Sender:     sender,
		Kind:       kind,
		Origin:     origin,
		PaneID:     pane,
		Seq:        seq,
		TS:         "2026-11-20T09:12:03.120Z",
		BodyType:   "image/jpeg",
		BodyLen:    len(body),
		BodySHA256: sha256Tag(body),
	}
}

func TestSignVerifyGoldenAndExtraFields(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	body := []byte("\xff\xd8\xff\xe0jpeg-frame-bytes")
	h := makeHeader("r_01TEST", 7, "m-01", "live.frame", "aux", "p-01", 1842, body)
	h.Extra = map[string]json.RawMessage{
		"t_ms":    json.RawMessage(`1234`),
		"profile": json.RawMessage(`"full"`),
		"source":  json.RawMessage(`"cdp"`),
		"w":       json.RawMessage(`1280`),
		"h":       json.RawMessage(`800`),
		"step":    json.RawMessage(`0`),
		"masked":  json.RawMessage(`0`),
		"lease":   json.RawMessage(`{"state":"agent","holder":"agent:coder"}`),
	}

	rawB64, sigB64, err := live.Sign(h, priv)
	if err != nil {
		t.Fatalf("Sign: %v", err)
	}

	// Independently verify base64url(JCS(header)) and base64(Ed25519(JCS)).
	rawHdr, err := base64.RawURLEncoding.Strict().DecodeString(rawB64)
	if err != nil {
		t.Fatalf("Trellis-Live decode: %v", err)
	}
	canon, err := envelope.Canonical(rawHdr)
	if err != nil || !bytes.Equal(rawHdr, canon) {
		t.Fatalf("Trellis-Live is not canonical JCS: %s (err=%v)", rawHdr, err)
	}
	sigBytes, err := base64.StdEncoding.Strict().DecodeString(sigB64)
	if err != nil {
		t.Fatalf("Trellis-Sig decode: %v", err)
	}
	if !ed25519.Verify(pub, rawHdr, sigBytes) {
		t.Fatal("independent Ed25519 verify failed")
	}

	v := live.NewVerifier(func() envelope.Pins {
		return envelope.Pins{
			Realm:    "r_01TEST",
			MinEpoch: 7,
			Senders:  map[string]ed25519.PublicKey{"m-01": pub},
		}
	})
	got, err := v.Verify(rawB64, sigB64, body, "m-01")
	if err != nil {
		t.Fatalf("Verify: %v", err)
	}
	if got.Seq != 1842 || got.PaneID != "p-01" || string(got.Extra["t_ms"]) != "1234" || string(got.Extra["step"]) != "0" {
		t.Fatalf("verified header mismatch: %+v", got)
	}
	if got.CorrID != nil {
		t.Fatalf("corr_id = %v, want nil", got.CorrID)
	}
}

func TestVerifyOrderAndDropReasons(t *testing.T) {
	minionPub, minionPriv, _ := ed25519.GenerateKey(rand.Reader)
	realmPub, realmPriv, _ := ed25519.GenerateKey(rand.Reader)
	pins := func() envelope.Pins {
		return envelope.Pins{
			Realm:    "r_01",
			MinEpoch: 5,
			Senders: map[string]ed25519.PublicKey{
				"m-1":      minionPub,
				"realm:ov": realmPub,
			},
		}
	}
	v := live.NewVerifier(pins)
	body := []byte("frame-data")

	assertDrop := func(name string, rawB64, sigB64 string, payload []byte, expectedSender, wantReason string) {
		t.Helper()
		_, err := v.Verify(rawB64, sigB64, payload, expectedSender)
		var de *live.DropError
		if !errors.As(err, &de) || de.Reason != wantReason {
			t.Fatalf("%s: err = %v, want reason %q", name, err, wantReason)
		}
	}

	// 0. Malformed base64url / JSON.
	assertDrop("bad_header_b64", "!!!", "AAAA", body, "", live.ReasonBadHeader)
	assertDrop("bad_header_json", base64.RawURLEncoding.EncodeToString([]byte("{not-json")), "AAAA", body, "", live.ReasonBadHeader)

	// 1. v checked BEFORE realm, epoch, sig.
	hBadV := makeHeader("wrong-realm", 1, "unknown", "live.frame", "aux", "p-1", 1, body)
	hBadV.V = 2
	bBadV, _ := live.SignRaw(hBadV)
	assertDrop("v_first", base64.RawURLEncoding.EncodeToString(bBadV), "bad-sig", body, "", live.ReasonBadVersion)

	// 2. realm checked BEFORE epoch and sig.
	hBadRealm := makeHeader("other-realm", 1, "unknown", "live.frame", "aux", "p-1", 1, body)
	bBadRealm, _ := live.SignRaw(hBadRealm)
	assertDrop("realm_before_epoch_sig", base64.RawURLEncoding.EncodeToString(bBadRealm), "bad-sig", body, "", live.ReasonForeignRealm)

	// 3. epoch checked BEFORE sig.
	hBadEpoch := makeHeader("r_01", 4, "unknown", "live.frame", "aux", "p-1", 1, body)
	bBadEpoch, _ := live.SignRaw(hBadEpoch)
	assertDrop("epoch_before_sig", base64.RawURLEncoding.EncodeToString(bBadEpoch), "bad-sig", body, "", live.ReasonStaleEpoch)

	// 4a. missing signature -> unsigned.
	hOK := makeHeader("r_01", 5, "m-1", "live.frame", "aux", "p-1", 1, body)
	rawOK, sigOK, err := live.Sign(hOK, minionPriv)
	if err != nil {
		t.Fatal(err)
	}
	assertDrop("unsigned", rawOK, "", body, "m-1", live.ReasonUnsigned)

	// 4b. unpinned sender.
	hUnpinned := makeHeader("r_01", 5, "m-999", "live.frame", "aux", "p-1", 1, body)
	rawUnp, sigUnp, _ := live.Sign(hUnpinned, minionPriv)
	assertDrop("unpinned", rawUnp, sigUnp, body, "", live.ReasonUnpinnedSender)

	// 4c. impostor (subject sender != header sender).
	assertDrop("impostor", rawOK, sigOK, body, "m-2", live.ReasonImpostor)

	// 4d. bad signature (wrong key).
	_, sigWrongKey, _ := live.Sign(hOK, realmPriv)
	assertDrop("bad_sig", rawOK, sigWrongKey, body, "m-1", live.ReasonBadSignature)

	// 5a. unknown kind (signed!), and non-live fleet kind ("hello") also rejected.
	hUnk := makeHeader("r_01", 5, "m-1", "live.nope", "aux", "p-1", 1, body)
	rawUnk, sigUnk, _ := live.Sign(hUnk, minionPriv)
	assertDrop("unknown_kind", rawUnk, sigUnk, body, "m-1", live.ReasonUnknownKind)

	hNonLive := makeHeader("r_01", 5, "m-1", "hello", "core", "", 1, []byte("{}"))
	hNonLive.BodyType = "application/json"
	rawNL, sigNL, _ := live.Sign(hNonLive, minionPriv)
	assertDrop("non_live_kind", rawNL, sigNL, []byte("{}"), "m-1", live.ReasonUnknownKind)

	// 5b. origin mismatch: origin core kind signed with origin aux.
	hLeaseAux := makeHeader("r_01", 5, "m-1", "live.lease", "aux", "p-1", 1, []byte("{}"))
	hLeaseAux.BodyType = "application/json"
	rawLA, sigLA, _ := live.Sign(hLeaseAux, minionPriv)
	assertDrop("origin_core_with_aux", rawLA, sigLA, []byte("{}"), "m-1", live.ReasonOriginMismatch)

	// 5c. origin mismatch: origin aux kind signed with origin core.
	hFrameCore := makeHeader("r_01", 5, "realm:ov", "live.frame", "core", "p-1", 1, body)
	rawFC, sigFC, _ := live.Sign(hFrameCore, realmPriv)
	assertDrop("origin_aux_with_core", rawFC, sigFC, body, "", live.ReasonOriginMismatch)

	// 5d. origin core signed with minion node key -> rejected (origin core requires realm key).
	hLeaseNodeCore := makeHeader("r_01", 5, "m-1", "live.lease", "core", "p-1", 1, []byte("{}"))
	hLeaseNodeCore.BodyType = "application/json"
	rawLNC, sigLNC, _ := live.Sign(hLeaseNodeCore, minionPriv)
	assertDrop("origin_core_node_key", rawLNC, sigLNC, []byte("{}"), "m-1", live.ReasonOriginMismatch)

	// 5e. M2O aux kind signed with realm key -> rejected; O2M aux kind signed with node key -> rejected; O2M aux signed with realm key -> accepted.
	hFrameRealmAux := makeHeader("r_01", 5, "realm:ov", "live.frame", "aux", "p-1", 1, body)
	rawFRA, sigFRA, _ := live.Sign(hFrameRealmAux, realmPriv)
	assertDrop("m2o_realm_key", rawFRA, sigFRA, body, "", live.ReasonOriginMismatch)

	hWatchNode := makeHeader("r_01", 5, "m-1", "live.watch", "aux", "", 1, []byte("{}"))
	hWatchNode.BodyType = "application/json"
	rawWN, sigWN, _ := live.Sign(hWatchNode, minionPriv)
	assertDrop("o2m_aux_node_key", rawWN, sigWN, []byte("{}"), "m-1", live.ReasonOriginMismatch)

	hWatchRealm := makeHeader("r_01", 5, "realm:ov", "live.watch", "aux", "", 1, []byte("{}"))
	hWatchRealm.BodyType = "application/json"
	rawWR, sigWR, _ := live.Sign(hWatchRealm, realmPriv)
	if _, err := v.Verify(rawWR, sigWR, []byte("{}"), ""); err != nil {
		t.Fatalf("o2m live.watch with realm key failed: %v", err)
	}

	// 5f. VerifyReply: accepts node-signed live.lease reply with origin aux, rejects origin core signed with node key.
	cid := "01REPLY"
	hLeaseRepAux := makeHeader("r_01", 5, "m-1", "live.lease", "aux", "p-1", 1, []byte(`{"ok":true}`))
	hLeaseRepAux.BodyType = "application/json"
	hLeaseRepAux.CorrID = &cid
	rawLRA, sigLRA, _ := live.Sign(hLeaseRepAux, minionPriv)
	if got, err := v.VerifyReply(rawLRA, sigLRA, []byte(`{"ok":true}`), "m-1"); err != nil || got.Origin != envelope.OriginAux {
		t.Fatalf("VerifyReply valid aux reply: got=%+v err=%v", got, err)
	}
	if _, err := v.VerifyReply(rawLNC, sigLNC, []byte("{}"), "m-1"); err == nil {
		t.Fatal("VerifyReply accepted node-signed origin core reply")
	}

	// 6. body_sha256 mismatch.
	assertDrop("bad_body_sha256", rawOK, sigOK, []byte("tampered"), "m-1", live.ReasonBadBodyHash)

	// 7a. body_len > 512 KiB (with matching body_sha256 and valid sig).
	big := bytes.Repeat([]byte("a"), live.MaxBodyBytes+1)
	hBig := makeHeader("r_01", 5, "m-1", "live.frame", "aux", "p-1", 1, big)
	rawBig, sigBig, _ := live.Sign(hBig, minionPriv)
	assertDrop("body_too_large", rawBig, sigBig, big, "m-1", live.ReasonBodyTooLarge)

	// 7b. body_len != len(body) while sha256 matches actual body.
	hBadLen := makeHeader("r_01", 5, "m-1", "live.frame", "aux", "p-1", 1, body)
	hBadLen.BodyLen = len(body) + 10
	rawBL, sigBL, _ := live.Sign(hBadLen, minionPriv)
	assertDrop("bad_body_len", rawBL, sigBL, body, "m-1", live.ReasonBadBodyLen)

	// 7c. application/json body must be JCS.
	nonJCS := []byte(`{"b":1, "a":2}`)
	hNonJCS := makeHeader("r_01", 5, "m-1", "live.overlay", "aux", "p-1", 1, nonJCS)
	hNonJCS.BodyType = "application/json"
	rawNJ, sigNJ, _ := live.Sign(hNonJCS, minionPriv)
	assertDrop("non_jcs_body", rawNJ, sigNJ, nonJCS, "m-1", live.ReasonBadSchema)

	// 8. seq replay per (sender, pane_id, kind). Note previous drops did NOT advance seq=1!
	if _, err := v.Verify(rawOK, sigOK, body, "m-1"); err != nil {
		t.Fatalf("first valid seq=1 failed (earlier drop tainted seq?): %v", err)
	}
	// Replay of seq=1 dropped.
	assertDrop("seq_replay", rawOK, sigOK, body, "m-1", live.ReasonSeqReplay)

	// Different pane_id or kind accepts seq=1.
	hOtherPane := makeHeader("r_01", 5, "m-1", "live.frame", "aux", "p-2", 1, body)
	rawOP, sigOP, _ := live.Sign(hOtherPane, minionPriv)
	if _, err := v.Verify(rawOP, sigOP, body, "m-1"); err != nil {
		t.Fatalf("other pane seq=1 failed: %v", err)
	}
	hOtherKind := makeHeader("r_01", 5, "m-1", "live.overlay", "aux", "p-1", 1, []byte(`{"a":1,"b":2}`))
	hOtherKind.BodyType = "application/json"
	rawOKind, sigOKind, _ := live.Sign(hOtherKind, minionPriv)
	if _, err := v.Verify(rawOKind, sigOKind, []byte(`{"a":1,"b":2}`), "m-1"); err != nil {
		t.Fatalf("other kind seq=1 failed: %v", err)
	}

	// Verify drop counters recorded every reason.
	counts := v.Counters()
	for _, reason := range []string{
		live.ReasonBadHeader, live.ReasonBadVersion, live.ReasonForeignRealm,
		live.ReasonStaleEpoch, live.ReasonUnsigned, live.ReasonUnpinnedSender,
		live.ReasonImpostor, live.ReasonBadSignature, live.ReasonUnknownKind,
		live.ReasonOriginMismatch, live.ReasonBadBodyHash, live.ReasonBodyTooLarge,
		live.ReasonBadBodyLen, live.ReasonBadSchema, live.ReasonSeqReplay,
	} {
		if counts[reason] == 0 {
			t.Errorf("drop counter for %q = 0, want >= 1", reason)
		}
	}
}

func TestVerifierBoundedSeqKeysAndReplayFloor(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	v := live.NewVerifier(func() envelope.Pins {
		return envelope.Pins{Realm: "r_01", MinEpoch: 1, Senders: map[string]ed25519.PublicKey{"m-1": pub}}
	})
	v.SetMaxSeqKeys(3)
	body := []byte("f")
	send := func(pane string, seq int64) error {
		h := makeHeader("r_01", 1, "m-1", "live.frame", "aux", pane, seq, body)
		r, s, err := live.Sign(h, priv)
		if err != nil {
			return err
		}
		_, err = v.Verify(r, s, body, "m-1")
		return err
	}
	for _, tc := range []struct {
		pane string
		seq  int64
	}{{"p-1", 10}, {"p-2", 20}, {"p-3", 5}, {"p-4", 25}} {
		if err := send(tc.pane, tc.seq); err != nil {
			t.Fatalf("%s seq=%d: %v", tc.pane, tc.seq, err)
		}
	}
	if got := v.TrackedSeqKeys(); got != 3 {
		t.Fatalf("TrackedSeqKeys = %d, want 3", got)
	}
	// Evicted p-1 (seq=10) cannot be replayed at seq<=10, but succeeds at seq=11.
	for _, replay := range []int64{9, 10} {
		var de *live.DropError
		if err := send("p-1", replay); !errors.As(err, &de) || de.Reason != live.ReasonSeqReplay {
			t.Fatalf("evicted replay seq=%d: err=%v, want seq_replay", replay, err)
		}
	}
	if err := send("p-1", 11); err != nil {
		t.Fatalf("p-1 seq=11 after eviction: %v", err)
	}
}
