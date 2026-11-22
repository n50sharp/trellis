package natsx

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"sync"
	"time"
)

const (
	logLineMax   = 512 // bytes per message, longer lines are cut
	logBurst     = 100 // lines allowed at once
	logPerSecond = 20  // sustained lines per second
)

// boundedLogger routes nats-server logging to slog, cutting long lines and dropping lines beyond
// a token bucket so a misbehaving client cannot flood the core log. Dropped lines are counted
// and reported on the next line that gets through. Fatalf logs at error level and never exits.
type boundedLogger struct {
	log     *slog.Logger
	mu      sync.Mutex
	tokens  float64
	last    time.Time
	dropped int
}

func newBoundedLogger(l *slog.Logger) *boundedLogger {
	if l == nil {
		l = slog.New(slog.NewJSONHandler(io.Discard, nil))
	}
	return &boundedLogger{log: l.With("component", "nats"), tokens: logBurst, last: time.Now()}
}

func (b *boundedLogger) emit(level slog.Level, format string, v ...any) {
	if !b.log.Enabled(context.Background(), level) {
		return
	}
	b.mu.Lock()
	now := time.Now()
	b.tokens += now.Sub(b.last).Seconds() * logPerSecond
	if b.tokens > logBurst {
		b.tokens = logBurst
	}
	b.last = now
	if b.tokens < 1 {
		b.dropped++
		b.mu.Unlock()
		return
	}
	b.tokens--
	dropped := b.dropped
	b.dropped = 0
	b.mu.Unlock()

	msg := fmt.Sprintf(format, v...)
	if len(msg) > logLineMax {
		msg = msg[:logLineMax] + "..."
	}
	if dropped > 0 {
		b.log.Log(context.Background(), level, msg, "dropped_before", dropped)
		return
	}
	b.log.Log(context.Background(), level, msg)
}

func (b *boundedLogger) Noticef(f string, v ...any) { b.emit(slog.LevelInfo, f, v...) }
func (b *boundedLogger) Warnf(f string, v ...any)   { b.emit(slog.LevelWarn, f, v...) }
func (b *boundedLogger) Fatalf(f string, v ...any)  { b.emit(slog.LevelError, f, v...) }
func (b *boundedLogger) Errorf(f string, v ...any)  { b.emit(slog.LevelError, f, v...) }
func (b *boundedLogger) Debugf(f string, v ...any)  { b.emit(slog.LevelDebug, f, v...) }
func (b *boundedLogger) Tracef(f string, v ...any)  { b.emit(slog.LevelDebug-4, f, v...) }
