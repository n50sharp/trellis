// Package priv is the narrow protocol between the user-level core and the optional admin helper `trellis-priv`
// (R33 card 4a, docs/spec/notes/r33-user-level-services.md Option B; architecture 3.3). The helper runs as root or
// LocalSystem and does exactly three things for the owner: create/delete an agent OS account and apply a folder ACL.
// Launch-as (card 4b) is reserved: OpLaunchAs is always refused here.
//
// Wire format: one JSON Request per connection, one JSON Response, then the connection closes. Every answer carries the
// protocol version; a Hello op is the handshake the core uses to detect the helper.
package priv

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
)

// Version is the protocol version the helper and the core must agree on.
const Version = 1

// Ops. OpLaunchAs is reserved for card 4b and refused in this version.
const (
	OpHello         = "hello"
	OpAccountCreate = "account.create"
	OpAccountDelete = "account.delete"
	OpACLApply      = "acl.apply"
	OpLaunchAs      = "launch.as"
)

// Rights an acl.apply may grant.
const (
	RightRead  = "read"
	RightWrite = "write"
)

// Refusal codes in Response.Code.
const (
	CodeBadRequest = "bad_request"
	CodeRefused    = "refused"
	CodeFailed     = "failed"
	CodeNotYet     = "not_implemented"
)

// AccountNamePattern is the only account name the helper will touch.
var AccountNamePattern = regexp.MustCompile(`^trellis-a-[a-z0-9-]{1,32}$`)

// Request is what the core sends. Unknown JSON fields are refused.
type Request struct {
	Op      string `json:"op"`
	Name    string `json:"name,omitempty"`    // account.create / account.delete: the OS user name
	Path    string `json:"path,omitempty"`    // acl.apply
	Account string `json:"account,omitempty"` // acl.apply
	Rights  string `json:"rights,omitempty"`  // acl.apply: read|write
}

// Response is what the helper answers.
type Response struct {
	OK      bool   `json:"ok"`
	Version int    `json:"version"`
	Code    string `json:"code,omitempty"`
	Error   string `json:"error,omitempty"`
	UID     int    `json:"uid,omitempty"` // account.create (Linux)
	GID     int    `json:"gid,omitempty"`
	SID     string `json:"sid,omitempty"` // account.create (Windows)
}

// ParseRequest decodes one request strictly (no unknown fields, no trailing data).
func ParseRequest(raw []byte) (Request, error) {
	var r Request
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&r); err != nil {
		return Request{}, fmt.Errorf("bad request: %w", err)
	}
	if dec.More() {
		return Request{}, fmt.Errorf("bad request: trailing data")
	}
	return r, nil
}

// Validate checks a request against the protocol rules. root is the owner's Trellis state dir: acl.apply paths must be
// root or below it, after cleaning, so ".." cannot climb out (symlinks are checked by the Ops with the real path).
func (r Request) Validate(root string) error {
	switch r.Op {
	case OpHello:
		return nil
	case OpAccountCreate, OpAccountDelete:
		if !AccountNamePattern.MatchString(r.Name) {
			return fmt.Errorf("account name %q is not trellis-a-[a-z0-9-]{1,32}", r.Name)
		}
		if r.Path != "" || r.Account != "" || r.Rights != "" {
			return fmt.Errorf("%s takes only a name", r.Op)
		}
		return nil
	case OpACLApply:
		if !AccountNamePattern.MatchString(r.Account) {
			return fmt.Errorf("account %q is not trellis-a-[a-z0-9-]{1,32}", r.Account)
		}
		if r.Rights != RightRead && r.Rights != RightWrite {
			return fmt.Errorf("rights %q must be read or write", r.Rights)
		}
		if r.Name != "" {
			return fmt.Errorf("acl.apply takes path, account and rights only")
		}
		if err := PathUnder(root, r.Path); err != nil {
			return err
		}
		return nil
	}
	return fmt.Errorf("op %q is not allowed", r.Op)
}

// PathUnder reports an error unless p is an absolute path equal to root or below it.
func PathUnder(root, p string) error {
	if root == "" {
		return fmt.Errorf("helper has no state dir configured")
	}
	if strings.ContainsRune(p, 0) || !filepath.IsAbs(p) {
		return fmt.Errorf("path %q must be absolute", p)
	}
	rel, err := filepath.Rel(filepath.Clean(root), filepath.Clean(p))
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return fmt.Errorf("path %q is outside the Trellis state dir", p)
	}
	return nil
}
