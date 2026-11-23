package natsx

// Tailnet-identity authentication (spec 006 design decision 3; architecture K14 and 8.2).

import (
	"crypto/ed25519"
	"crypto/subtle"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/nats-io/nats-server/v2/server"

	"trellis.dev/core/internal/cred"
	"trellis.dev/core/internal/errs"
)

// Tags admitted to the fleet channel.
const (
	TagMinion  = "tag:trellis-minion"
	TagPending = "tag:trellis-pending"
)

// Reject reasons passed to Config.OnReject.
const (
	RejectNotSpliced  = "not_spliced"   // came in on the loopback port, not the injected listener
	RejectWhoIs       = "whois_failed"  // tailnet could not identify the address
	RejectTag         = "wrong_tag"     // node lacks tag:trellis-minion / tag:trellis-pending
	RejectUnknown     = "unknown_node"  // node key not in the registry
	RejectInactive    = "inactive_node" // registry entry revoked or not active
	RejectBadToken    = "bad_token"     // a token was presented and it is not the internal one
	RejectBadNodeID   = "bad_node_id"   // registry returned an id unusable in subjects
	RejectNotAClient  = "not_a_client"  // route, gateway or leaf connection
	RejectNoRemoteAdr = "no_remote_addr"
	// Credential admission (spec 007 design decision 7), only with Config.RequireCred.
	RejectCredMissing = "cred_missing" // no tc1. connect token
	RejectCredInvalid = "cred_invalid" // bad signature, malformed, or another node's credential
	RejectCredExpired = "cred_expired"
)

// CredPrefix starts a channel credential connect token (cred.Token).
const CredPrefix = "tc1."

// WhoIsFunc resolves an original remote address (host:port) to a tailnet node key and tags.
type WhoIsFunc func(remoteAddr string) (nodeKey string, tags []string, err error)

// LookupFunc resolves a tailnet node key to the registered node id; found reports presence.
type LookupFunc func(nodeKey string) (nodeID string, active bool)

var nodeIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// ValidNodeID reports whether id can be used as a subject token and stream name part.
func ValidNodeID(id string) bool { return nodeIDRe.MatchString(id) }

type authenticator struct {
	token    string
	whois    WhoIsFunc
	lookup   LookupFunc
	splice   *spliceTable
	onReject func(remoteAddr, reason string)
	reqCred  bool
	realmPub ed25519.PublicKey
}

var _ server.Authentication = (*authenticator)(nil)

func (a *authenticator) reject(addr, reason string) bool {
	if a.onReject != nil {
		a.onReject(addr, reason)
	}
	return false
}

// Check admits the in-process overlord client (token) or a spliced tailnet client whose node is
// tagged minion/pending and present and active in the registry, with per-node permissions.
func (a *authenticator) Check(c server.ClientAuthentication) bool {
	ra := c.RemoteAddress()
	if ra == nil {
		return a.reject("", RejectNoRemoteAdr)
	}
	seen := ra.String()
	if c.Kind() != server.CLIENT {
		return a.reject(seen, RejectNotAClient)
	}
	tok := ""
	if o := c.GetOpts(); o != nil {
		tok = o.Token
	}
	if tok != "" && !strings.HasPrefix(tok, CredPrefix) {
		if subtle.ConstantTimeCompare([]byte(tok), []byte(a.token)) == 1 {
			c.RegisterUser(&server.User{Username: "overlord"})
			return true
		}
		return a.reject(seen, RejectBadToken)
	}
	orig, ok := a.splice.get(seen)
	if !ok {
		return a.reject(seen, RejectNotSpliced)
	}
	key, tags, err := a.whois(orig)
	if err != nil || key == "" {
		return a.reject(orig, RejectWhoIs)
	}
	tagOK := false
	for _, t := range tags {
		if t == TagMinion || t == TagPending {
			tagOK = true
			break
		}
	}
	if !tagOK {
		return a.reject(orig, RejectTag)
	}
	id, active := a.lookup(key)
	if id == "" {
		return a.reject(orig, RejectUnknown)
	}
	if !active {
		return a.reject(orig, RejectInactive)
	}
	if !ValidNodeID(id) {
		return a.reject(orig, RejectBadNodeID)
	}
	if a.reqCred { // the credential must be this node's: id from the WhoIs row, not from the token
		if tok == "" {
			return a.reject(orig, RejectCredMissing)
		}
		cr, err := cred.Verify(tok, a.realmPub, time.Now())
		var e *errs.Error
		if errors.As(err, &e) && e.Code == errs.EExpired {
			return a.reject(orig, RejectCredExpired)
		}
		if err != nil || cr.NodeID != id || cr.TailnetKey != key {
			return a.reject(orig, RejectCredInvalid)
		}
		a.splice.setExp(seen, cr.Expires)
	}
	c.RegisterUser(&server.User{Username: id, Permissions: NodePermissions(id)})
	return true
}

// NodePermissions are the subject permissions of node id (architecture 8.2): its own evt and req
// subjects, replies to requests it received, and the JetStream API calls needed to pull and ack
// from its own CMD stream consumer; subscribe to its own cmd subjects, broadcasts, sys and its
// own inbox. A node must use nats.CustomInboxPrefix(InboxPrefix(id)). Live subjects: spec 008 O8b.
// Sprint 9 (spec 009 O9a): publish its own mem.ledger (ledger.batch); subscribe its own
// req.log.tail (an overlord request to the minion; task.* ride the existing cmd.> and evt.>).
func NodePermissions(id string) *server.Permissions {
	stream := StreamName(id)
	return &server.Permissions{
		Publish: &server.SubjectPermission{Allow: []string{
			"trellis.v1.m." + id + ".evt.>",
			"trellis.v1.m." + id + ".req.>",
			"trellis.v1.m." + id + ".live.frame.*",
			"trellis.v1.m." + id + ".live.overlay.*",
			"trellis.v1.m." + id + ".mem.ledger",
			"$JS.API.CONSUMER.INFO." + stream + "." + id,
			"$JS.API.CONSUMER.MSG.NEXT." + stream + "." + id,
			"$JS.ACK." + stream + "." + id + ".>",
		}},
		Subscribe: &server.SubjectPermission{Allow: []string{
			"trellis.v1.m." + id + ".cmd.>",
			"trellis.v1.m." + id + ".live.watch",
			"trellis.v1.m." + id + ".live.lease",
			"trellis.v1.m." + id + ".live.input",
			"trellis.v1.m." + id + ".req.log.tail",
			"trellis.v1.all.>",
			"trellis.v1.sys.>",
			InboxPrefix(id) + ".>",
		}},
		// Allows publishing to the reply subject of a request this node received (_INBOX replies).
		Response: &server.ResponsePermission{MaxMsgs: 1, Expires: 0},
	}
}

// InboxPrefix is the inbox prefix node id must use for request-reply ("_INBOX.<id>").
func InboxPrefix(id string) string { return "_INBOX." + id }
