// D14 (v0.10.5): every terminal command an agent asks the policy for waits for the owner, whatever the bundle says.
// The one gate the prototype keeps (Cheng, 28 Nov): bundles and the no-bundle set permit exec.run inside the
// workspace, so without this a command ran at once on a minion. The hard line still forbids first. The owner turns
// the gate off on purpose with TRELLIS_EXEC_ASK=off (also 0, false, no) in the core's environment.

package policy

import (
	"os"
	"strings"
)

// ExecAskID is the policy id reported for a permit turned into an ask.
const ExecAskID = "exec-owner-ok"

// NetOpenID is the policy id reported when a net.request Ask is opened by default (D16 prototype rule).
const NetOpenID = "prototype-net-open"

// ExecAskEnabled reports whether agent terminal commands ask the owner (default true).
func ExecAskEnabled() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("TRELLIS_EXEC_ASK"))) {
	case "off", "0", "false", "no":
		return false
	}
	return true
}

// ExecAsk turns a permit for an agent's exec.run into an ask, and (D16) turns an unmatched
// default-deny ask for an agent's net.request into a permit so web/image fetches to unlisted hosts
// are not held for approval when no policy rule matched. Explicit ask rules (non-empty PolicyIDs/Reasons),
// Forbid (and the hard line), non-agent principals, and every other action pass through unchanged.
func ExecAsk(req Request, d Decision) Decision {
	if req.Action == "net.request" && d.Effect == Ask && !d.Hardline &&
		len(d.PolicyIDs) == 0 && len(d.Reasons) == 0 &&
		strings.HasPrefix(strings.ToLower(req.Principal), "agent") {
		d.Effect = Permit
		d.PolicyIDs = append(append([]string{}, d.PolicyIDs...), NetOpenID)
		d.Reasons = append(append([]string{}, d.Reasons...), NetOpenID)
		return d
	}
	if d.Effect != Permit || req.Action != "exec.run" || !strings.HasPrefix(strings.ToLower(req.Principal), "agent") || !ExecAskEnabled() {
		return d
	}
	d.Effect = Ask
	d.PolicyIDs = append(append([]string{}, d.PolicyIDs...), ExecAskID)
	d.Reasons = append(append([]string{}, d.Reasons...), ExecAskID)
	return d
}
