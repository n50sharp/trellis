package heartbeat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"time"

	"trellis.dev/core/internal/fleet"
)

// SenderConfig configures a minion heartbeat Sender.
type SenderConfig struct {
	Link     *fleet.Link
	NodeID   string
	Interval time.Duration    // default 15 s
	Timeout  time.Duration    // default 5 s
	Info     func() Info      // optional; defaults to zero Info
	Now      func() time.Time // optional; defaults to time.Now
	OnReply  func(Lease)      // optional callback receiving decoded reply lease
}

// Sender emits periodic core heartbeats from a minion to the overlord via Link.Request.
// Failed or timed-out requests are counted and never queued in any outbox.
type Sender struct {
	cfg      SenderConfig
	started  time.Time
	failures atomic.Uint64
}

// NewSender validates cfg and returns a Sender with defaults applied.
func NewSender(cfg SenderConfig) (*Sender, error) {
	if cfg.Link == nil {
		return nil, errors.New("heartbeat: sender needs a Link")
	}
	if strings.TrimSpace(cfg.NodeID) == "" {
		return nil, errors.New("heartbeat: sender needs a NodeID")
	}
	if cfg.Interval <= 0 {
		cfg.Interval = DefaultInterval
	}
	if cfg.Timeout <= 0 {
		cfg.Timeout = DefaultTimeout
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	if cfg.Info == nil {
		cfg.Info = func() Info { return Info{} }
	}
	return &Sender{
		cfg:     cfg,
		started: cfg.Now().UTC(),
	}, nil
}

// Failures returns the number of failed or timed-out heartbeat requests.
func (s *Sender) Failures() uint64 { return s.failures.Load() }

// SendOnce sends a single heartbeat request and passes any valid reply Lease to OnReply.
func (s *Sender) SendOnce() error {
	now := s.cfg.Now().UTC()
	info := s.cfg.Info()
	uptime := int64(now.Sub(s.started).Seconds())
	if uptime < 0 {
		uptime = 0
	}
	payload := beatPayload{
		NodeID:      s.cfg.NodeID,
		CoreVersion: info.CoreVersion,
		AuxVersion:  info.AuxVersion,
		Restarts:    info.Restarts,
		Probation:   info.Probation,
		UptimeS:     uptime,
		TS:          now.Format(time.RFC3339Nano),
	}
	rep, err := s.cfg.Link.Request("heartbeat", s.cfg.NodeID, payload, s.cfg.Timeout)
	if err != nil {
		s.failures.Add(1)
		return err
	}
	if rep.Kind != "heartbeat.reply" {
		s.failures.Add(1)
		return fmt.Errorf("heartbeat: unexpected reply kind %q", rep.Kind)
	}
	var rp replyPayload
	if err := json.Unmarshal(rep.Payload, &rp); err != nil {
		s.failures.Add(1)
		return fmt.Errorf("heartbeat: decode reply: %w", err)
	}
	until, err := time.Parse(time.RFC3339Nano, rp.Lease.Until)
	if err != nil {
		s.failures.Add(1)
		return fmt.Errorf("heartbeat: parse lease until: %w", err)
	}
	lease := Lease{
		Realm: rp.Lease.Realm,
		Epoch: rp.Lease.Epoch,
		Until: until,
	}
	if s.cfg.OnReply != nil {
		s.cfg.OnReply(lease)
	}
	return nil
}

// Run sends one heartbeat immediately and then every Interval until ctx is canceled.
func (s *Sender) Run(ctx context.Context) {
	if ctx.Err() != nil {
		return
	}
	_ = s.SendOnce()

	t := time.NewTicker(s.cfg.Interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			_ = s.SendOnce()
		}
	}
}
