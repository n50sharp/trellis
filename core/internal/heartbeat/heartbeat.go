// Package heartbeat implements the core-only minion heartbeat sender and overlord health tracker.
//
// Specification references:
//   - specs/006-m2-the-fleet/spec.md scenario 10 and design decision 7
//   - docs/spec/01-prd.md story E18-S02
//   - docs/spec/03-architecture.md K10 (Core telemetry), K12 (Realm authority)
//   - docs/spec/05-design.md section 4 (heartbeat, heartbeat.reply) and section 3.2 (node_health)
package heartbeat

import (
	"context"
	"time"

	"trellis.dev/core/internal/ledger"
)

const (
	// DefaultInterval is the default heartbeat send and check interval (15 s).
	DefaultInterval = 15 * time.Second

	// DefaultTimeout is the default request timeout for a heartbeat reply (5 s).
	DefaultTimeout = 5 * time.Second

	// DefaultMissed is the default number of missed intervals before marking a node unhealthy.
	DefaultMissed = 3

	// StateHealthy and StateUnhealthy are the node_health states.
	StateHealthy   = "healthy"
	StateUnhealthy = "unhealthy"

	// Principal is the ledger principal used when appending node_health events.
	Principal = "core:heartbeat"
)

// Info describes the node's core-observed runtime metadata carried in each heartbeat.
// AuxVersion is empty when aux is stopped; Sender has no dependency on aux.
type Info struct {
	CoreVersion string `json:"core_version"`
	AuxVersion  string `json:"aux_version"`
	Restarts    int    `json:"restarts"`
	Probation   bool   `json:"probation"`
}

// Lease is the realm lease returned by the overlord in heartbeat.reply.
type Lease struct {
	Realm string    `json:"realm"`
	Epoch int64     `json:"epoch"`
	Until time.Time `json:"until"`
}

// NodeState is the tracker's view of one minion, returned by State and Snapshot.
type NodeState struct {
	NodeID   string    `json:"node_id"`
	State    string    `json:"state"`
	LastSeen time.Time `json:"last_seen"`
	Missed   int       `json:"missed"`
	Info     Info      `json:"info"`
}

// Appender appends events to the core ledger; *ledger.Writer satisfies it.
type Appender interface {
	Append(ctx context.Context, events []ledger.Event) ([]ledger.Receipt, error)
}

type beatPayload struct {
	NodeID      string `json:"node_id"`
	CoreVersion string `json:"core_version"`
	AuxVersion  string `json:"aux_version"`
	Restarts    int    `json:"restarts"`
	Probation   bool   `json:"probation"`
	UptimeS     int64  `json:"uptime_s"`
	TS          string `json:"ts"`
}

type leaseWire struct {
	Realm string `json:"realm"`
	Epoch int64  `json:"epoch"`
	Until string `json:"until"`
}

type replyPayload struct {
	Lease leaseWire `json:"lease"`
	TS    string    `json:"ts"`
}
