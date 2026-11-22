package fleet

import (
	"bytes"
	"io/fs"
	"os"
	"path/filepath"
	"testing"
)

// The embedded copy under core/internal/fleet/schema must equal schema/v1/fleet byte for byte.
func TestEmbeddedSchemaMatchesRepo(t *testing.T) {
	repo := filepath.Join("..", "..", "..", "schema", "v1", "fleet")
	seen := map[string]bool{}
	err := fs.WalkDir(schemaFS, "schema", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel := p[len("schema/"):]
		seen[rel] = true
		emb, err := fs.ReadFile(schemaFS, p)
		if err != nil {
			return err
		}
		disk, err := os.ReadFile(filepath.Join(repo, filepath.FromSlash(rel)))
		if err != nil {
			t.Errorf("%s: missing in schema/v1/fleet: %v", rel, err)
			return nil
		}
		if !bytes.Equal(normalizeEOL(emb), normalizeEOL(disk)) {
			t.Errorf("%s: embedded copy differs from schema/v1/fleet", rel)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	err = filepath.WalkDir(repo, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel, _ := filepath.Rel(repo, p)
		if !seen[filepath.ToSlash(rel)] {
			t.Errorf("%s: in schema/v1/fleet but not embedded", rel)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func normalizeEOL(b []byte) []byte { return bytes.ReplaceAll(b, []byte("\r\n"), []byte("\n")) }

func TestKindTable(t *testing.T) {
	k := DefaultKinds()
	want := map[string]struct{ dir, origin, subject string }{
		"hello":           {DirM2O, OriginC, "trellis.v1.m.<id>.evt.hello"},
		"heartbeat":       {DirM2O, OriginC, "trellis.v1.m.<id>.evt.heartbeat"},
		"heartbeat.reply": {DirO2M, OriginC, "_INBOX.<id>"},
		"realm.announce":  {DirSYS, OriginC, "trellis.v1.sys.realm"},
		"node.ping":       {DirO2M, OriginC, "trellis.v1.m.<id>.cmd.node.ping"},
	}
	if len(k.Names()) != len(want) {
		t.Fatalf("kinds = %v, want %d", k.Names(), len(want))
	}
	for name, w := range want {
		spec, ok := k.Lookup(name)
		if !ok {
			t.Fatalf("kind %q missing", name)
		}
		if spec.Direction != w.dir || spec.Origin != w.origin || spec.Subject != w.subject {
			t.Errorf("%s = %+v, want %+v", name, spec, w)
		}
		if spec.schema == nil {
			t.Errorf("%s: payload schema not loaded", name)
		}
	}
	if _, ok := k.Lookup("task.assign"); ok {
		t.Error("task.assign must not be in the sprint-6 table")
	}
	s, err := k.SubjectFor("heartbeat", "m1")
	if err != nil || s != "trellis.v1.m.m1.evt.heartbeat" {
		t.Errorf("SubjectFor = %q, %v", s, err)
	}
	if _, err := k.SubjectFor("heartbeat", ""); err == nil {
		t.Error("SubjectFor with empty id must fail for an <id> subject")
	}
	if _, err := k.SubjectFor("heartbeat", "a.b"); err == nil {
		t.Error("SubjectFor must refuse an id with a subject separator")
	}
	if s, err := k.SubjectFor("realm.announce", ""); err != nil || s != "trellis.v1.sys.realm" {
		t.Errorf("SubjectFor realm.announce = %q, %v", s, err)
	}
	if _, err := k.SubjectFor("nope", "m1"); err == nil {
		t.Error("SubjectFor unknown kind must fail")
	}
}

func TestLoadKindsRejectsBadTable(t *testing.T) {
	cases := map[string]string{
		"bad direction": `{"kinds":[{"kind":"a","subject":"s","direction":"UP","origin":"C","payload":"p.json"}]}`,
		"bad origin":    `{"kinds":[{"kind":"a","subject":"s","direction":"M2O","origin":"Z","payload":"p.json"}]}`,
		"duplicate":     `{"kinds":[{"kind":"a","subject":"s","direction":"M2O","origin":"C","payload":"p.json"},{"kind":"a","subject":"s","direction":"M2O","origin":"C","payload":"p.json"}]}`,
		"no schema":     `{"kinds":[{"kind":"a","subject":"s","direction":"M2O","origin":"C","payload":"missing.json"}]}`,
	}
	read := func(name string) ([]byte, error) {
		if name == "p.json" {
			return []byte(`{"type":"object"}`), nil
		}
		return nil, os.ErrNotExist
	}
	for name, table := range cases {
		if _, err := LoadKinds([]byte(table), read); err == nil {
			t.Errorf("%s: LoadKinds accepted a bad table", name)
		}
	}
}
