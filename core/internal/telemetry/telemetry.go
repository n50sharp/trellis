// Package telemetry implements the core flight recorder ring buffer
// (docs/spec/03-architecture.md K10, docs/spec/05-design.md 2.2, E15-S07).
package telemetry

import (
	"bytes"
	"encoding/json"
	"io"
	"sync"
	"time"
)

const (
	DefaultMaxAge   = 10 * time.Minute
	DefaultMaxBytes = 8 * 1024 * 1024
)

type Entry struct {
	TS     time.Time `json:"ts"`
	Source string    `json:"source"`
	Text   string    `json:"text"`
}

type Config struct {
	MaxAge   time.Duration
	MaxBytes int
	Now      func() time.Time
}

type Recorder struct {
	mu       sync.Mutex
	maxAge   time.Duration
	maxBytes int
	nowFn    func() time.Time
	entries  []Entry
	head     int
	bytes    int
}

func NewRecorder(cfg Config) *Recorder {
	if cfg.MaxAge <= 0 {
		cfg.MaxAge = DefaultMaxAge
	}
	if cfg.MaxBytes <= 0 {
		cfg.MaxBytes = DefaultMaxBytes
	}
	if cfg.Now == nil {
		cfg.Now = func() time.Time { return time.Now().UTC() }
	}
	return &Recorder{maxAge: cfg.MaxAge, maxBytes: cfg.MaxBytes, nowFn: cfg.Now}
}

func entrySize(e Entry) int { return len(e.Source) + len(e.Text) }

func (r *Recorder) Record(source, text string) {
	now := r.nowFn().UTC()
	r.mu.Lock()
	defer r.mu.Unlock()
	r.pruneAgeLocked(now)
	if len(source) > r.maxBytes {
		return
	}
	if len(source)+len(text) > r.maxBytes {
		text = text[:r.maxBytes-len(source)]
	}
	e := Entry{TS: now, Source: source, Text: text}
	sz := entrySize(e)
	for r.head < len(r.entries) && r.bytes+sz > r.maxBytes {
		r.bytes -= entrySize(r.entries[r.head])
		r.entries[r.head] = Entry{}
		r.head++
	}
	r.entries = append(r.entries, e)
	r.bytes += sz
	r.compactLocked()
}

func (r *Recorder) pruneAgeLocked(now time.Time) {
	cutoff := now.Add(-r.maxAge)
	for r.head < len(r.entries) && r.entries[r.head].TS.Before(cutoff) {
		r.bytes -= entrySize(r.entries[r.head])
		r.entries[r.head] = Entry{}
		r.head++
	}
	r.compactLocked()
}

func (r *Recorder) compactLocked() {
	if r.head == len(r.entries) {
		r.entries, r.head, r.bytes = r.entries[:0], 0, 0
	} else if r.head > 64 && r.head*2 >= len(r.entries) {
		n := copy(r.entries, r.entries[r.head:])
		clear(r.entries[n:])
		r.entries, r.head = r.entries[:n], 0
	}
}

func (r *Recorder) Snapshot() []Entry {
	now := r.nowFn().UTC()
	r.mu.Lock()
	defer r.mu.Unlock()
	r.pruneAgeLocked(now)
	out := make([]Entry, len(r.entries)-r.head)
	copy(out, r.entries[r.head:])
	return out
}

func (r *Recorder) WriteJSONL(w io.Writer) error {
	for _, e := range r.Snapshot() {
		var buf bytes.Buffer
		enc := json.NewEncoder(&buf)
		enc.SetEscapeHTML(false)
		if err := enc.Encode(e); err != nil {
			return err
		}
		if _, err := w.Write(buf.Bytes()); err != nil {
			return err
		}
	}
	return nil
}

func (r *Recorder) Writer(source string) io.Writer {
	return &lineWriter{rec: r, source: source}
}

type lineWriter struct {
	rec    *Recorder
	source string
	mu     sync.Mutex
	buf    []byte
}

func (w *lineWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.buf = append(w.buf, p...)
	for {
		idx := bytes.IndexByte(w.buf, '\n')
		if idx < 0 {
			if len(w.buf) > w.rec.maxBytes {
				w.rec.Record(w.source, string(bytes.TrimSuffix(w.buf, []byte{'\r'})))
				w.buf = w.buf[:0]
			}
			break
		}
		line := bytes.TrimSuffix(w.buf[:idx], []byte{'\r'})
		w.rec.Record(w.source, string(line))
		w.buf = w.buf[idx+1:]
	}
	return len(p), nil
}
