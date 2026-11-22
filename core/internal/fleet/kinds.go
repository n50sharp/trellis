// Package fleet implements the core side of fleet messaging: the kind table and payload
// schemas, a signed Link over a pluggable Transport (send, request-reply, broadcast),
// loud rejection with peer_rejected reasons and counters, receiver dedupe and the SQLite
// outbox.
//
// Spec: specs/006-m2-the-fleet/spec.md scenarios 5, 7, 9 and design decisions 4, 5, 6;
// docs/spec/03-architecture.md sections 8.3 (Envelope), 8.4 (dedupe) and 8.5 (outbox);
// docs/spec/05-design.md section 4 (fleet message types). Stories E12-S05 (client half),
// E12-S06, E12-S08. Sprint 7 kinds and scopes: specs/007-m2-join-and-trust design decisions 6 to 10.
package fleet

import (
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"path"
	"sort"
	"strings"
)

// Directions of a kind (schema/v1/fleet/kinds.json).
const (
	DirO2M   = "O2M"   // overlord to one minion
	DirM2O   = "M2O"   // minion to overlord
	DirO2ALL = "O2ALL" // overlord to all minions
	DirSYS   = "SYS"   // system channel
	DirLocal = "LOCAL" // delivered inside one core to fleet.subscribe only, never on the wire
)

// Scopes a kind needs (spec 007 design decision 6); ScopeNone marks core system kinds.
const (
	ScopeView      = "view"
	ScopePauseKill = "pause_kill"
	ScopeWork      = "work"
	ScopeNone      = "none"
)

// Origins of a kind: C core only (privileged), X aux through fleet.send.
const (
	OriginC = "C"
	OriginX = "X"
)

// BroadcastPrefix is the subject prefix for overlord-to-all messages.
const BroadcastPrefix = "trellis.v1.all."

// schemaFS holds a byte-for-byte copy of schema/v1/fleet (kinds_test.go checks it).
//
//go:embed schema
var schemaFS embed.FS

// KindSpec is one row of the kind table.
type KindSpec struct {
	Kind      string `json:"kind"`
	Subject   string `json:"subject"`
	Direction string `json:"direction"`
	Origin    string `json:"origin"`
	Scope     string `json:"scope"`
	Payload   string `json:"payload"`

	schema *schemaNode
}

// Kinds is a loaded kind table with its payload schemas.
type Kinds struct {
	byKind map[string]*KindSpec
}

// LoadKinds parses a kinds.json table; read resolves each payload schema path.
func LoadKinds(table []byte, read func(name string) ([]byte, error)) (*Kinds, error) {
	var doc struct {
		Kinds []KindSpec `json:"kinds"`
	}
	if err := json.Unmarshal(table, &doc); err != nil {
		return nil, fmt.Errorf("fleet: parse kind table: %w", err)
	}
	k := &Kinds{byKind: map[string]*KindSpec{}}
	for i := range doc.Kinds {
		s := doc.Kinds[i]
		if s.Kind == "" || s.Subject == "" {
			return nil, fmt.Errorf("fleet: kind table row %d: kind and subject are required", i)
		}
		switch s.Direction {
		case DirO2M, DirM2O, DirO2ALL, DirSYS, DirLocal:
		default:
			return nil, fmt.Errorf("fleet: kind %q: bad direction %q", s.Kind, s.Direction)
		}
		if s.Origin != OriginC && s.Origin != OriginX {
			return nil, fmt.Errorf("fleet: kind %q: bad origin %q", s.Kind, s.Origin)
		}
		switch s.Scope {
		case ScopeView, ScopePauseKill, ScopeWork, ScopeNone:
		default:
			return nil, fmt.Errorf("fleet: kind %q: bad scope %q", s.Kind, s.Scope)
		}
		if _, dup := k.byKind[s.Kind]; dup {
			return nil, fmt.Errorf("fleet: kind %q listed twice", s.Kind)
		}
		raw, err := read(s.Payload)
		if err != nil {
			return nil, fmt.Errorf("fleet: kind %q: payload schema %q: %w", s.Kind, s.Payload, err)
		}
		node, err := parseSchema(raw)
		if err != nil {
			return nil, fmt.Errorf("fleet: kind %q: payload schema %q: %w", s.Kind, s.Payload, err)
		}
		s.schema = node
		k.byKind[s.Kind] = &s
	}
	return k, nil
}

var defaultKinds = func() *Kinds {
	table, err := fs.ReadFile(schemaFS, "schema/kinds.json")
	if err != nil {
		panic(err)
	}
	k, err := LoadKinds(table, func(name string) ([]byte, error) {
		return fs.ReadFile(schemaFS, path.Join("schema", name))
	})
	if err != nil {
		panic(err)
	}
	return k
}()

// DefaultKinds returns the embedded kind table (sprint 6 kinds plus the sprint-7 kinds of spec 007).
func DefaultKinds() *Kinds { return defaultKinds }

// Lookup returns the spec of kind.
func (k *Kinds) Lookup(kind string) (KindSpec, bool) {
	s, ok := k.byKind[kind]
	if !ok {
		return KindSpec{}, false
	}
	return *s, true
}

// Names returns the kinds in sorted order.
func (k *Kinds) Names() []string {
	out := make([]string, 0, len(k.byKind))
	for n := range k.byKind {
		out = append(out, n)
	}
	sort.Strings(out)
	return out
}

// Known returns the kind set for envelope.Pins.KnownKinds.
func (k *Kinds) Known() map[string]bool {
	out := make(map[string]bool, len(k.byKind))
	for n := range k.byKind {
		out[n] = true
	}
	return out
}

// SubjectFor fills the kind's subject template with node id.
func (k *Kinds) SubjectFor(kind, id string) (string, error) {
	s, ok := k.byKind[kind]
	if !ok {
		return "", fmt.Errorf("fleet: unknown kind %q", kind)
	}
	if !strings.Contains(s.Subject, "<id>") {
		return s.Subject, nil
	}
	if err := checkSubjectToken(id); err != nil {
		return "", fmt.Errorf("fleet: kind %q: %w", kind, err)
	}
	return strings.ReplaceAll(s.Subject, "<id>", id), nil
}

func checkSubjectToken(id string) error {
	if id == "" {
		return errors.New("node id is empty")
	}
	if strings.ContainsAny(id, ".*> \t\r\n") {
		return fmt.Errorf("node id %q is not a single subject token", id)
	}
	return nil
}
