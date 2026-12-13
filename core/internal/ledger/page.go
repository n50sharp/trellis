// Bounded ledger paging across index, scan, and imported event sources (docs/spec/05-design.md section 1 and 2.2).
package ledger

import (
	"context"
	"sync/atomic"
)

var readObserver atomic.Pointer[func(source string, rows int)]

// SetReadObserver installs a fetch observer for Writer.Page ("index" or "scan" and row count)
// and returns a function that removes it. Nil in production; used by tests.
func SetReadObserver(fn func(source string, rows int)) (restore func()) {
	if fn == nil {
		readObserver.Store(nil)
		return func() {}
	}
	readObserver.Store(&fn)
	return func() { readObserver.Store(nil) }
}

func observeRead(source string, rows int) {
	if fn := readObserver.Load(); fn != nil {
		(*fn)(source, rows)
	}
}

// Page returns up to limit matching events (capped at DefaultMaxQueryLimit = 500) starting at cursor,
// together with the next cursor (0 when no more matching events remain). It owns index-vs-scan and
// local-vs-imported routing: local reads try the sidecar index without rebuilding it and fall back to
// bounded 500-row scans; Imported=true pages imported_events by arrival order (ImportSeq); a foreign
// NodeID pages that origin's seq space.
func (w *Writer) Page(ctx context.Context, f QueryFilter, cursor int64, limit int) ([]Event, int64, error) {
	nf, err := normalizeQueryFilter(f)
	if err != nil {
		return nil, 0, err
	}
	if limit <= 0 || limit > DefaultMaxQueryLimit {
		limit = DefaultMaxQueryLimit
	}
	nf.Limit = limit
	if cursor < 1 {
		cursor = 1
	}

	if nf.Imported {
		return scanPages(nf, cursor, limit, func(c int64) ([]Event, error) {
			return w.importedSinceEvents(nf.NodeID, c, DefaultMaxQueryLimit)
		}, func(ev Event) int64 { return ev.ImportSeq })
	}

	if nf.AfterSeq >= cursor {
		cursor = nf.AfterSeq + 1
	}
	nf.AfterSeq = 0

	if nf.NodeID != "" && nf.NodeID != w.NodeID() {
		return scanPages(nf, cursor, limit, func(c int64) ([]Event, error) {
			return w.ImportedEvents(nf.NodeID, c, DefaultMaxQueryLimit)
		}, func(ev Event) int64 { return ev.Seq })
	}

	if len(nf.EventIDs) == 0 {
		res, ok, err := w.ReadIndexed(ctx, nf, cursor, limit)
		if err != nil {
			return nil, 0, err
		}
		if ok {
			observeRead("index", len(res.Events))
			var next int64
			if res.HasMore && len(res.Events) > 0 {
				next = res.Events[len(res.Events)-1].Seq + 1
			}
			return res.Events, next, nil
		}
	}

	return scanPages(nf, cursor, limit, func(c int64) ([]Event, error) {
		page, err := w.Read(c, DefaultMaxQueryLimit)
		if err == nil {
			observeRead("scan", len(page))
		}
		return page, err
	}, func(ev Event) int64 { return ev.Seq })
}

func scanPages(
	f QueryFilter,
	cursor int64,
	limit int,
	fetch func(cursor int64) ([]Event, error),
	seqOf func(Event) int64,
) ([]Event, int64, error) {
	out := make([]Event, 0, min(limit, DefaultMaxQueryLimit))
	for {
		page, err := fetch(cursor)
		if err != nil {
			return nil, 0, err
		}
		for _, ev := range page {
			if !eventMatchesFilter(ev, f) {
				continue
			}
			if len(out) == limit {
				return out, seqOf(out[len(out)-1]) + 1, nil
			}
			out = append(out, ev)
		}
		if len(page) < DefaultMaxQueryLimit {
			return out, 0, nil
		}
		if len(out) == limit {
			return out, seqOf(out[len(out)-1]) + 1, nil
		}
		cursor = seqOf(page[len(page)-1]) + 1
	}
}
