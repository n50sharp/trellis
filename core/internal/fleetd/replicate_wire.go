package fleetd

// e2e009 S4 (docs/spec/03-architecture.md K8): connects the replication pieces. A minion starts a Replicator
// per session (push after the acked seq, every ReplEvery); the overlord registers ReplServer.Handler for
// ledger.batch and stores verified events as imported events in its ledger (ledger.Writer.Import), which
// ledger.read serves with the minion's fleet id as node_id. Both need cfg.Ledger to be a ledger store (*ledger.Writer).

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
	Path() string
}

// startReplicator pushes this minion's ledger to the overlord until ctx ends (one link session).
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
		}}
	r.repl = srv
	r.OnKind(KindLedgerBatch, srv.Handler(r.Link))
	_, err := r.Link().Listen("trellis.v1.m.*.mem.>")
	return err
}
