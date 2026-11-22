// Package deps pins core third-party modules required by docs/spec/05-design.md
// section 6.3 and specs/001-m1-foundation/plan.md so they remain in go.mod and
// go.sum before later wave-1 cards import them directly.
package deps

import (
	// Later cards use cedar-go in core/internal/policy (T006).
	_ "github.com/cedar-policy/cedar-go"
	// Later cards use jcs in core/internal/envelope and ledger (T002, T003).
	_ "github.com/gowebpki/jcs"
	// Later cards use x/sys for peer credentials and OS primitives (T008).
	_ "golang.org/x/sys/cpu"
	// Later cards use modernc.org/sqlite in core/internal/ledger (T003).
	_ "modernc.org/sqlite"
	// Sprint 6 (specs/006): tsnet node in every core (ADR-009, spike T060).
	_ "tailscale.com/tsnet"
	// Sprint 6: in-process NATS JetStream server on the overlord (ADR-002) and the client on every core.
	_ "github.com/nats-io/nats-server/v2/server"
	_ "github.com/nats-io/nats.go"
	_ "github.com/nats-io/nats.go/jetstream"
)
