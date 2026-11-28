package main

// R33 card 4a (docs/spec/notes/r33-user-level-services.md Option B): detect the optional admin helper `trellis-priv`
// from the user-level core. The helper is present when its socket/pipe answers the version handshake; then accounts
// uses it (accounts.Config.Helper) and the mode resolves to isolated. Without it card 2's same-user mode stays, and
// that is logged once. serve_proc.go (not part of this card) calls privHelperForServe at start and passes the result to
// resolveAgentMode(isolation, helper != nil) and accounts.Config.Helper.
//
// Not to be confused with helper.go: `trellisd helper` is the broker's typed-op child, a different thing.

import (
	"context"
	"fmt"
	"io"
	"sync"
	"time"

	"trellis.dev/core/internal/priv"
)

var privAbsentLogged sync.Once

// detectPrivHelper handshakes with the helper behind dial. It returns nil when there is none or it speaks another
// protocol version, and says so once on logw.
func detectPrivHelper(ctx context.Context, dial priv.Dialer, logw io.Writer) *priv.Client {
	if dial == nil {
		return nil
	}
	c := &priv.Client{Dial: dial}
	hctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	if err := c.Detect(hctx); err != nil {
		privAbsentLogged.Do(func() {
			fmt.Fprintf(logw, "trellisd: no admin helper (%v); agents run as your user (same-user mode). Install it with --isolation for per-agent accounts.\n", err)
		})
		return nil
	}
	return c
}

// privHelperForServe is the one call serve makes: the helper client for this OS and user, or nil.
func privHelperForServe(ctx context.Context, logw io.Writer) *priv.Client {
	return detectPrivHelper(ctx, privDialerForCurrentUser(), logw)
}
