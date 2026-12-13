package registry

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"trellis.dev/core/internal/errs"
)

func code(err error) string {
	var e *errs.Error
	if errors.As(err, &e) {
		return e.Code
	}
	return ""
}

func pubHex(t *testing.T) string {
	t.Helper()
	pub, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(pub)
}

func open(t *testing.T, dir string) *Registry {
	t.Helper()
	r, err := Open(dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { r.Close() })
	return r
}

func TestAddGetListReopen(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	r := open(t, dir)
	clock := time.Date(2026, 11, 22, 10, 0, 0, 0, time.UTC)
	r.Now = func() time.Time { return clock }

	pa, pb := pubHex(t), pubHex(t)
	a, err := r.Add(ctx, "nodekey:aaaa", pa, "trellis-m-ryzen", "windows")
	if err != nil {
		t.Fatalf("Add a: %v", err)
	}
	if !strings.HasPrefix(a.NodeID, "n_") || len(a.NodeID) < 20 || a.State != StateActive || !a.AddedAt.Equal(clock) || !a.LastSeen.IsZero() {
		t.Fatalf("node a = %+v", a)
	}
	b, err := r.Add(ctx, "nodekey:bbbb", pb, "trellis-m-lxd", "linux")
	if err != nil {
		t.Fatalf("Add b: %v", err)
	}
	if a.NodeID == b.NodeID {
		t.Fatal("node ids must be unique")
	}
	if _, err := r.Add(ctx, "nodekey:aaaa", pubHex(t), "x", "linux"); code(err) != errs.E_CONFLICT {
		t.Fatalf("duplicate tailnet key: %v", err)
	}

	got, err := r.Get(ctx, "nodekey:aaaa")
	if err != nil || !reflect.DeepEqual(got, a) {
		t.Fatalf("Get = %+v, %v; want %+v", got, err, a)
	}
	if _, err := r.Get(ctx, "nodekey:none"); code(err) != errs.E_NOT_FOUND {
		t.Fatalf("Get missing: %v", err)
	}
	byID, err := r.GetByID(ctx, b.NodeID)
	if err != nil || !reflect.DeepEqual(byID, b) {
		t.Fatalf("GetByID = %+v, %v", byID, err)
	}

	clock = clock.Add(time.Minute)
	if err := r.Touch(ctx, a.NodeID, clock); err != nil {
		t.Fatalf("Touch: %v", err)
	}
	if err := r.Touch(ctx, "n_missing", clock); code(err) != errs.E_NOT_FOUND {
		t.Fatalf("Touch missing: %v", err)
	}
	if err := r.Revoke(ctx, b.NodeID); err != nil {
		t.Fatalf("Revoke: %v", err)
	}
	if err := r.Revoke(ctx, "n_missing"); code(err) != errs.E_NOT_FOUND {
		t.Fatalf("Revoke missing: %v", err)
	}
	if ok, _ := r.Active(ctx, "nodekey:bbbb"); ok {
		t.Fatal("revoked node must not be active")
	}
	if ok, _ := r.Active(ctx, "nodekey:aaaa"); !ok {
		t.Fatal("node a must be active")
	}
	if ok, err := r.Active(ctx, "nodekey:none"); ok || err != nil {
		t.Fatalf("unknown key Active = %v, %v", ok, err)
	}
	// A revoked tailnet key cannot be added again.
	if _, err := r.Add(ctx, "nodekey:bbbb", pb, "trellis-m-lxd", "linux"); code(err) != errs.E_CONFLICT {
		t.Fatalf("re-add revoked: %v", err)
	}
	r.Close()

	r2 := open(t, dir)
	list, err := r2.List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 || list[0].NodeID != a.NodeID || list[1].NodeID != b.NodeID {
		t.Fatalf("List after reopen = %+v", list)
	}
	if !list[0].LastSeen.Equal(clock) || list[0].State != StateActive {
		t.Fatalf("node a after reopen = %+v", list[0])
	}
	if list[1].State != StateRevoked || list[1].Host != "trellis-m-lxd" || list[1].OS != "linux" || list[1].NodePub != pb {
		t.Fatalf("node b after reopen = %+v", list[1])
	}
	if _, err := os.Stat(filepath.Join(dir, DBFile)); err != nil {
		t.Fatalf("registry.db not in state dir: %v", err)
	}
}

func TestAddValidates(t *testing.T) {
	ctx := context.Background()
	r := open(t, t.TempDir())
	cases := []struct{ key, pub, host, os string }{
		{"", pubHex(t), "h", "linux"},
		{"nodekey:x", "zz", "h", "linux"},
		{"nodekey:x", hex.EncodeToString(make([]byte, 31)), "h", "linux"},
		{"nodekey:x", pubHex(t), "h", "plan9"},
	}
	for i, c := range cases {
		if _, err := r.Add(ctx, c.key, c.pub, c.host, c.os); code(err) != errs.E_BAD_REQUEST {
			t.Errorf("case %d: got %v, want E_BAD_REQUEST", i, err)
		}
	}
}

func TestOpenEmptyDir(t *testing.T) {
	if _, err := Open(""); code(err) != errs.E_BAD_REQUEST {
		t.Fatalf("Open(\"\") = %v", err)
	}
}
