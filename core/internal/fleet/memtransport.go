package fleet

// In-memory Transport fake (specs/006-m2-the-fleet design decision 1: everything that needs the
// real tailnet or NATS sits behind an interface with a fake). Delivery is synchronous, subjects
// match with NATS wildcards ("*" one token, ">" the rest).

import (
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"
)

// MemHub is a shared in-memory bus; Client returns one peer's Transport on it.
type MemHub struct {
	mu    sync.Mutex
	subs  []*memSub
	next  int
	acks  int
	nacks int
}

type memSub struct {
	hub     *MemHub
	pattern string
	handler Handler
	closed  bool
}

func (s *memSub) Unsubscribe() error {
	s.hub.mu.Lock()
	defer s.hub.mu.Unlock()
	s.closed = true
	for i, x := range s.hub.subs {
		if x == s {
			s.hub.subs = append(s.hub.subs[:i], s.hub.subs[i+1:]...)
			break
		}
	}
	return nil
}

// NewMemHub returns an empty hub.
func NewMemHub() *MemHub { return &MemHub{} }

// Acks and Nacks count handler results (nil = ack) across all deliveries.
func (h *MemHub) Acks() int  { h.mu.Lock(); defer h.mu.Unlock(); return h.acks }
func (h *MemHub) Nacks() int { h.mu.Lock(); defer h.mu.Unlock(); return h.nacks }

// Client returns a Transport whose messages are stamped with From = from.
func (h *MemHub) Client(from string) Transport { return &memClient{hub: h, from: from} }

type memClient struct {
	hub  *MemHub
	from string
}

func (c *memClient) Publish(subject string, data []byte, msgID string) error {
	return c.hub.deliver(Msg{Subject: subject, Data: data, MsgID: msgID, From: c.from})
}

func (c *memClient) Subscribe(subject string, handler Handler) (Subscription, error) {
	if subject == "" || handler == nil {
		return nil, errors.New("fleet: subscribe needs a subject and a handler")
	}
	s := &memSub{hub: c.hub, pattern: subject, handler: handler}
	c.hub.mu.Lock()
	c.hub.subs = append(c.hub.subs, s)
	c.hub.mu.Unlock()
	return s, nil
}

func (c *memClient) Request(subject string, data []byte, timeout time.Duration) ([]byte, error) {
	c.hub.mu.Lock()
	c.hub.next++
	inbox := fmt.Sprintf("_INBOX.%s.%d", c.from, c.hub.next)
	c.hub.mu.Unlock()
	ch := make(chan []byte, 1)
	sub, err := c.Subscribe(inbox, func(m Msg) error {
		select {
		case ch <- m.Data:
		default:
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	defer sub.Unsubscribe()
	if err := c.hub.deliver(Msg{Subject: subject, Reply: inbox, Data: data, From: c.from}); err != nil {
		return nil, err
	}
	select {
	case b := <-ch:
		return b, nil
	case <-time.After(timeout):
		return nil, ErrTimeout
	}
}

// ErrTimeout is returned by Request when no reply arrives in time.
var ErrTimeout = errors.New("fleet: request timed out")

// ErrNoResponders is returned when a request matches no subscriber.
var ErrNoResponders = errors.New("fleet: no responders")

func (h *MemHub) deliver(m Msg) error {
	h.mu.Lock()
	var targets []*memSub
	for _, s := range h.subs {
		if !s.closed && SubjectMatch(s.pattern, m.Subject) {
			targets = append(targets, s)
		}
	}
	h.mu.Unlock()
	if len(targets) == 0 && m.Reply != "" {
		return ErrNoResponders
	}
	for _, s := range targets {
		err := s.handler(m)
		h.mu.Lock()
		if err == nil {
			h.acks++
		} else {
			h.nacks++
		}
		h.mu.Unlock()
	}
	return nil
}

// SubjectMatch reports whether subject matches a NATS pattern ("*" one token, ">" one or more).
func SubjectMatch(pattern, subject string) bool {
	p := strings.Split(pattern, ".")
	s := strings.Split(subject, ".")
	for i, tok := range p {
		if tok == ">" {
			return i == len(p)-1 && len(s) > i
		}
		if i >= len(s) || (tok != "*" && tok != s[i]) {
			return false
		}
	}
	return len(p) == len(s)
}
