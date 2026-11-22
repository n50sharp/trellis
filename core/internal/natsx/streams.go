package natsx

// Durable per-minion command streams (spec 006 design decision 4; architecture 8.2 and 8.4).

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/nats-io/nats.go/jetstream"

	"trellis.dev/core/internal/envelope"
)

// Stream and consumer settings for CMD_<id>.
const (
	DuplicateWindow = 2 * time.Minute
	CmdMaxAge       = 7 * 24 * time.Hour
	CmdAckWait      = 30 * time.Second
)

// StreamName is the command stream of node id: "CMD_<id>".
func StreamName(id string) string { return "CMD_" + id }

// ConsumerName is the durable consumer of node id on its command stream (the node id itself).
func ConsumerName(id string) string { return id }

// CmdSubject is the subject of an overlord command of kind to node id.
func CmdSubject(id, kind string) string { return "trellis.v1.m." + id + ".cmd." + kind }

// EvtSubject, ReqSubject, AllSubject and SysSubject build the other subjects of 8.2.
func EvtSubject(id, kind string) string { return "trellis.v1.m." + id + ".evt." + kind }
func ReqSubject(id, kind string) string { return "trellis.v1.m." + id + ".req." + kind }
func AllSubject(kind string) string     { return "trellis.v1.all." + kind }
func SysSubject(kind string) string     { return "trellis.v1.sys." + kind }

// EnsureMinionStream creates or updates stream CMD_<id> on trellis.v1.m.<id>.cmd.> (file storage,
// work-queue retention, 2 min duplicate window, 7 day max age; the server fsyncs every message
// because Start sets SyncAlways) and the node's durable pull consumer (explicit ack, AckWait 30 s).
func EnsureMinionStream(ctx context.Context, js jetstream.JetStream, id string) (jetstream.Consumer, error) {
	if !ValidNodeID(id) {
		return nil, fmt.Errorf("natsx: invalid node id %q", id)
	}
	st, err := js.CreateOrUpdateStream(ctx, jetstream.StreamConfig{
		Name:       StreamName(id),
		Subjects:   []string{"trellis.v1.m." + id + ".cmd.>"},
		Storage:    jetstream.FileStorage,
		Retention:  jetstream.WorkQueuePolicy,
		Duplicates: DuplicateWindow,
		MaxAge:     CmdMaxAge,
		Replicas:   1,
	})
	if err != nil {
		return nil, fmt.Errorf("natsx: stream %s: %w", StreamName(id), err)
	}
	c, err := st.CreateOrUpdateConsumer(ctx, jetstream.ConsumerConfig{
		Durable:       ConsumerName(id),
		AckPolicy:     jetstream.AckExplicitPolicy,
		AckWait:       CmdAckWait,
		DeliverPolicy: jetstream.DeliverAllPolicy,
	})
	if err != nil {
		return nil, fmt.Errorf("natsx: consumer %s: %w", ConsumerName(id), err)
	}
	return c, nil
}

// EnsureMinionStream is EnsureMinionStream on the server's internal client.
func (s *Server) EnsureMinionStream(ctx context.Context, id string) (jetstream.Consumer, error) {
	js, err := s.JetStream()
	if err != nil {
		return nil, err
	}
	return EnsureMinionStream(ctx, js, id)
}

// MinionConsumer binds node id's client to its durable consumer (needs only CONSUMER.INFO).
func MinionConsumer(ctx context.Context, js jetstream.JetStream, id string) (jetstream.Consumer, error) {
	return js.Consumer(ctx, StreamName(id), ConsumerName(id))
}

// PublishEnvelope publishes env as JSON to subject through JetStream with Nats-Msg-Id = env.MsgID,
// so a republish inside DuplicateWindow is dropped by the server (PubAck.Duplicate is true).
func PublishEnvelope(ctx context.Context, js jetstream.JetStream, subject string, env envelope.Envelope) (*jetstream.PubAck, error) {
	if env.MsgID == "" {
		return nil, errors.New("natsx: envelope has no msg_id")
	}
	if subject == "" || strings.ContainsAny(subject, " \t\r\n*>") {
		return nil, fmt.Errorf("natsx: invalid subject %q", subject)
	}
	data, err := json.Marshal(env)
	if err != nil {
		return nil, fmt.Errorf("natsx: marshal envelope: %w", err)
	}
	return js.Publish(ctx, subject, data, jetstream.WithMsgID(env.MsgID))
}

// PublishCommand publishes overlord command env to node id on CmdSubject(id, env.Kind).
func (s *Server) PublishCommand(ctx context.Context, id string, env envelope.Envelope) (*jetstream.PubAck, error) {
	if !ValidNodeID(id) {
		return nil, fmt.Errorf("natsx: invalid node id %q", id)
	}
	js, err := s.JetStream()
	if err != nil {
		return nil, err
	}
	return PublishEnvelope(ctx, js, CmdSubject(id, env.Kind), env)
}
