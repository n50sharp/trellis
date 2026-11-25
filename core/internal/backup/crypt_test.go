package backup

import (
	"bytes"
	"testing"
)

func TestSealOpenRoundTrip(t *testing.T) {
	priv, pub, err := GenerateOwnerKey()
	if err != nil {
		t.Fatal(err)
	}
	pk, _ := ParsePrivate(priv)
	pu, _ := ParsePublic(pub)
	s, err := Seal(pu, []byte("realm key"))
	if err != nil {
		t.Fatal(err)
	}
	got, err := Open(pk, s)
	if err != nil || !bytes.Equal(got, []byte("realm key")) {
		t.Fatalf("open: %q %v", got, err)
	}
	s[len(s)-1] ^= 1
	if _, err := Open(pk, s); err == nil {
		t.Fatal("tampered data opened")
	}
}
