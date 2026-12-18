package fleetd

// e2e009 S4 (docs/spec/03-architecture.md K8): connects the replication pieces. A minion starts a Replicator
// per session (push after the acked seq, every ReplEvery); the overlord registers ReplServer.Handler for
// ledger.batch and stores verified events as imported events in its ledger (ledger.Writer.Import), which
// ledger.read serves with the minion's fleet id as node_id. Both need cfg.Ledger to be a ledger store (*ledger.Writer).
// bk1d: at session start, before it pushes, the minion takes back its own events the overlord holds past its
// head (Replicator.CatchUp; the overlord answers ledger.fetch from ledger.Writer.ImportedOriginal).

import (
	"context"
	"time"

	"trellis.dev/core/internal/ledger"
)

// ledgerStore is what replication needs of cfg.Ledger beyond realm.Appender.
type ledgerStore interface {
	LedgerReader
	Import(ctx context.Context, origin string, events []ledger.Event) error
	ImportedHead(node string) (seq int64, hash, ts, ledgerNode string, err error)
	ImportedOriginal(origin string, fromSeq int64, limit int) ([]ledger.Event, error)
	Path() string
}

// startReplicator takes back this minion's own events the overlord holds past its head (a restore from an
// older backup), then pushes its ledger to the overlord until ctx ends (one link session). The catch-up runs
// before the first push; a refusal or an unanswered request is logged and replication carries on.
func (r *Runtime) startReplicator(ctx context.Context, id string) {
	st, ok := r.cfg.Ledger.(ledgerStore)
	if !ok {
		return
	}
	rp, err := OpenReplicator(st.Path(), id, st, r.Link)
	if err != nil {
		r.cfg.Logf("fleetd: replicator: %v", err)
		return
	}
	every := r.cfg.ReplEvery
	if every <= 0 {
		every = time.Second
	}
	r.wg.Add(1)
	go func() {
		defer r.wg.Done()
		defer rp.Close()
		// In this goroutine, not the session's: an overlord that does not answer ledger.fetch (an older build)
		// costs one request timeout here and does not hold up hello, heartbeats or the outbox.
		if n, err := rp.CatchUp(ctx); err != nil {
			r.cfg.Logf("%v", err)
		} else if n > 0 {
			r.cfg.Logf("fleetd: ledger catch-up: took back %d of this machine's own events from the overlord", n)
		}
		rp.Run(ctx, every, nil)
	}()
}

// serveReplication registers the overlord side of ledger.batch.
func (r *Runtime) serveReplication() error {
	st, ok := r.cfg.Ledger.(ledgerStore)
	if !ok {
		return nil
	}
	srv := &ReplServer{Epoch: r.ident.Epoch,
		// Stored under the authenticated sender (env.Sender, the fleet id): ledger node ids are not unique.
		Deliver: func(node string, evs []ledger.Event) error { return st.Import(context.Background(), node, evs) },
		Head: func(node string) (int64, string, string, string) {
			seq, hash, ts, ln, _ := st.ImportedHead(node)
			return seq, hash, ts, ln
		},
		Fetch: st.ImportedOriginal}
	r.repl = srv
	r.OnKind(KindLedgerBatch, srv.Handler(r.Link))
	r.OnKind(KindLedgerFetch, srv.FetchHandler(r.Link))
	_, err := r.Link().Listen("trellis.v1.m.*.mem.>")
	return err
}
