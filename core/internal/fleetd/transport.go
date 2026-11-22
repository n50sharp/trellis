package fleetd

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"

	"trellis.dev/core/internal/fleet"
)

// natsTransport is a fleet.Transport over one NATS connection (spec 006 design decisions 3, 4, 6).
// Publish to a durable subject (a .cmd. or .evt. subject, captured by CMD_<id> / EVT_<id>) is a
// JetStream publish with Nats-Msg-Id and returns nil only after the stream ack; other subjects
// (inboxes, all., sys.) are a core publish followed by a flush. Subscribe on a subject for which
// durable() returns a consumer reads that durable pull consumer and acks after the handler.
type natsTransport struct {
	nc      *nats.Conn
	js      jetstream.JetStream
	durable func(subject string) (cons jetstream.Consumer, from string)
	from    func(subject string) string // publisher of a plain subject; nil = ""
}

func isDurable(subject string) bool {
	return strings.Contains(subject, ".cmd.") || strings.Contains(subject, ".evt.")
}

func (t *natsTransport) Publish(subject string, data []byte, msgID string) error {
	if isDurable(subject) {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_, err := t.js.Publish(ctx, subject, data, jetstream.WithMsgID(msgID))
		return err
	}
	if err := t.nc.Publish(subject, data); err != nil {
		return err
	}
	return t.nc.FlushTimeout(5 * time.Second)
}

func (t *natsTransport) Request(subject string, data []byte, timeout time.Duration) ([]byte, error) {
	m, err := t.nc.Request(subject, data, timeout)
	switch {
	case errors.Is(err, nats.ErrNoResponders):
		return nil, fleet.ErrNoResponders
	case errors.Is(err, nats.ErrTimeout):
		return nil, fleet.ErrTimeout
	case err != nil:
		return nil, err
	}
	return m.Data, nil
}

func (t *natsTransport) Subscribe(subject string, h fleet.Handler) (fleet.Subscription, error) {
	if t.durable != nil {
		if cons, from := t.durable(subject); cons != nil {
			cc, err := cons.Consume(func(m jetstream.Msg) {
				msg := fleet.Msg{Subject: m.Subject(), Data: m.Data(), From: from}
				if hd := m.Headers(); hd != nil {
					msg.MsgID = hd.Get(nats.MsgIdHdr)
				}
				if h(msg) == nil {
					_ = m.Ack()
				} else {
					_ = m.NakWithDelay(time.Second)
				}
			}, jetstream.PullMaxMessages(16)) // each chunk is ~170 KiB: the default 500 would buffer ~85 MiB and the server closes a slow client
			if err != nil {
				return nil, err
			}
			return consumeSub{cc}, nil
		}
	}
	sub, err := t.nc.Subscribe(subject, func(m *nats.Msg) {
		from := ""
		if t.from != nil {
			from = t.from(m.Subject)
		}
		_ = h(fleet.Msg{Subject: m.Subject, Reply: m.Reply, Data: m.Data, MsgID: m.Header.Get(nats.MsgIdHdr), From: from})
	})
	if err != nil {
		return nil, err
	}
	return sub, nil
}

type consumeSub struct{ cc jetstream.ConsumeContext }

func (c consumeSub) Unsubscribe() error {
	c.cc.Stop()
	<-c.cc.Closed()
	return nil
}

// swapTransport lets one long-lived Link outlive NATS sessions: the minion's Link seals and
// queues while offline; Publish fails with errLinkDown until a session sets cur.
type swapTransport struct {
	mu  sync.RWMutex
	cur fleet.Transport
}

var errLinkDown = errors.New("fleetd: link down")

func (s *swapTransport) set(t fleet.Transport) { s.mu.Lock(); s.cur = t; s.mu.Unlock() }

func (s *swapTransport) get() (fleet.Transport, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.cur == nil {
		return nil, errLinkDown
	}
	return s.cur, nil
}

func (s *swapTransport) Publish(subject string, data []byte, msgID string) error {
	t, err := s.get()
	if err != nil {
		return err
	}
	return t.Publish(subject, data, msgID)
}

func (s *swapTransport) Request(subject string, data []byte, timeout time.Duration) ([]byte, error) {
	t, err := s.get()
	if err != nil {
		return nil, err
	}
	return t.Request(subject, data, timeout)
}

func (s *swapTransport) Subscribe(subject string, h fleet.Handler) (fleet.Subscription, error) {
	t, err := s.get()
	if err != nil {
		return nil, err
	}
	return t.Subscribe(subject, h)
}
