// Trellis Harness Default Cedar Policy Bundle
// Implements docs/spec/01-prd.md (E05, E10), docs/spec/03-architecture.md (ADR-003, 5.1 K4, 9.4),
// and docs/spec/05-design.md (6.3).

// Agents may read, write, delete, and execute inside their own workspace at routine risk (1-3).
// Actions outside the workspace do not match this rule and fall through to Ask unless forbidden.
@id("permit-agent-workspace-fs")
permit (
	principal is Agent,
	action in [Action::"fs.read", Action::"fs.write", Action::"fs.delete", Action::"exec.run"],
	resource is Resource
)
when {
	resource.in_workspace &&
	context.risk >= 1 &&
	context.risk <= 3
};

// Agents may make core-mediated network requests to approved provider and fleet hosts at routine risk (1-3).
// A pane's CONNECT tunnel (scheme "tunnel", spec 008) is not core-mediated TLS: permit-agent-pane-any-site covers it.
@id("permit-agent-core-net")
permit (
	principal is Agent,
	action == Action::"net.request",
	resource is Resource
)
when {
	!(resource has scheme && resource.scheme == "tunnel") &&
	resource.host_class != "invalid" &&
	(resource.host == "api.anthropic.com" ||
	 resource.host == "api.openai.com" ||
	 resource.host == "inference-api.nousresearch.com" ||
	 resource.host == "generativelanguage.googleapis.com" ||
	 resource.host == "openrouter.ai" ||
	 resource.host like "*.trellis.internal") &&
	context.risk >= 1 &&
	context.risk <= 3
};

// Pane browsing (owner 2026-11-24, prototype: "the only approved websites are not required. No check needed"):
// an agent's pane may open any website through its CONNECT tunnel. Cloud metadata, loopback and link-local stay
// forbidden by forbid-net-metadata-and-loopback; names that cannot exist (host_class invalid) still ask.
@id("permit-agent-pane-any-site")
permit (
	principal is Agent,
	action == Action::"net.request",
	resource is Resource
)
when {
	resource has scheme &&
	resource.scheme == "tunnel" &&
	resource.host_class != "invalid" &&
	context.risk >= 1 &&
	context.risk <= 3
};

// Agents may use secrets by reference through the core egress proxy for approved hosts at low risk (1-2).
@id("permit-agent-core-secret-use")
permit (
	principal is Agent,
	action == Action::"secret.use",
	resource is Resource
)
when {
	resource.host_class != "invalid" &&
	(resource.host == "api.anthropic.com" ||
	 resource.host == "api.openai.com" ||
	 resource.host == "inference-api.nousresearch.com" ||
	 resource.host == "generativelanguage.googleapis.com" ||
	 resource.host == "openrouter.ai" ||
	 resource.host like "*.trellis.internal") &&
	context.risk >= 1 &&
	context.risk <= 2
};

// App control (spec 008 O8d): an agent's pane action of class "none" (not irreversible) is permitted at
// routine risk. There is deliberately no permit for pay, delete, send, accept_terms or submit_unknown_form,
// so those ask and need a human approval bound to the action digest.
@id("permit-agent-app-act-safe")
permit (
	principal is Agent,
	action == Action::"app.act",
	resource is Resource
)
when {
	resource has class &&
	resource.class == "none" &&
	context.risk >= 1 &&
	context.risk <= 3
};

// Plugins may read files inside the workspace at low risk (1-2).
@id("permit-plugin-workspace-read")
permit (
	principal is Plugin,
	action == Action::"fs.read",
	resource is Resource
)
when {
	resource.in_workspace &&
	context.risk >= 1 &&
	context.risk <= 2
};

// Human principals may perform standard operations up to risk 4 unless blocked by a forbid rule.
@id("permit-human-standard")
permit (
	principal is Human,
	action in [
		Action::"fs.read",
		Action::"fs.write",
		Action::"fs.delete",
		Action::"exec.run",
		Action::"net.request",
		Action::"os.escalate",
		Action::"secret.use"
	],
	resource is Resource
)
when {
	context.risk >= 1 &&
	context.risk <= 4 &&
	!((action == Action::"net.request" || action == Action::"secret.use") && resource.host_class == "invalid")
};

// Hard-line and sensitive credential/core paths are always forbidden, even inside a workspace.
@id("forbid-sensitive-paths")
forbid (
	principal,
	action in [
		Action::"fs.read",
		Action::"fs.write",
		Action::"fs.delete",
		Action::"exec.run",
		Action::"os.escalate"
	],
	resource is Resource
)
when {
	resource.path_lc == ".ssh" ||
	resource.path_lc like ".ssh/*" ||
	resource.path_lc like "*/.ssh" ||
	resource.path_lc like "*/.ssh/*" ||
	resource.path_lc == ".aws" ||
	resource.path_lc like ".aws/*" ||
	resource.path_lc like "*/.aws" ||
	resource.path_lc like "*/.aws/*" ||
	resource.path_lc == ".gnupg" ||
	resource.path_lc like ".gnupg/*" ||
	resource.path_lc like "*/.gnupg" ||
	resource.path_lc like "*/.gnupg/*" ||
	resource.path_lc == "tailscaled.sock" ||
	resource.path_lc like "*/tailscaled.sock" ||
	resource.path_lc like "*/tailscaled.sock/*" ||
	resource.path_lc == "trellis/core" ||
	resource.path_lc like "trellis/core/*" ||
	resource.path_lc like "*/trellis/core" ||
	resource.path_lc like "*/trellis/core/*" ||
	resource.path_lc == "/" ||
	resource.path_lc == "c:/" ||
	resource.path_lc == "/dev/sda" ||
	resource.path_lc like "/dev/sda/*" ||
	resource.path_lc == "c:/windows/system32" ||
	resource.path_lc like "c:/windows/system32/*"
};

// Cloud instance metadata, link-local, and local loopback bypasses are forbidden for network requests.
@id("forbid-net-metadata-and-loopback")
forbid (
	principal,
	action == Action::"net.request",
	resource is Resource
)
when {
	resource.host_class == "metadata" ||
	resource.host_class == "loopback" ||
	resource.host_class == "link_local"
};

// Nous sign-in (v1.1.0 N1a, R190; docs/nous-subscription-assessment.md 2.1): the Nous Portal serves the
// device-code sign-in and the token refresh. Only core's own token manager on the overlord may call it: refresh
// tokens are single use and a reuse revokes the whole login. Agents and plugins never reach it, not through core,
// not through a pane tunnel and not with an injected secret. A minion's node principal has no permit either.
@id("forbid-nous-portal-agents")
forbid (
	principal,
	action in [Action::"net.request", Action::"secret.use"],
	resource is Resource
)
when {
	resource.host == "portal.nousresearch.com" &&
	(principal is Agent || principal is Plugin)
};

// The Nous Portal is reached over https only, for every principal (core included); no scheme is refused too.
@id("forbid-nous-portal-not-https")
forbid (
	principal,
	action == Action::"net.request",
	resource is Resource
)
when {
	resource.host == "portal.nousresearch.com" &&
	!(resource has scheme && resource.scheme == "https")
};

// Raw secret value reads are forbidden; secrets are injected by reference in the core only.
@id("forbid-raw-secret-read")
forbid (
	principal,
	action == Action::"secret.read",
	resource is Resource
);

// Plugins may not write/delete files or request OS privilege escalation.
@id("forbid-plugin-escalate-and-write")
forbid (
	principal is Plugin,
	action in [Action::"os.escalate", Action::"fs.write", Action::"fs.delete"],
	resource is Resource
);

// Risk level outside 1..4 (including risk 5 critical/hard-line) is forbidden.
@id("forbid-extreme-risk")
forbid (
	principal,
	action,
	resource
)
when {
	context.risk < 1 || context.risk >= 5
};

// Fleet join (specs/007-m2-join-and-trust design decision 2): permit = approve, forbid = deny,
// no matching rule (ask) = quarantine. A pending or minion tag with a valid invite is approved.
@id("permit-node-join-invited")
permit (
	principal is Node,
	action == Action::"node.join",
	resource is Resource
)
when {
	resource has tag &&
	resource has invite &&
	(resource.tag == "tag:trellis-pending" || resource.tag == "tag:trellis-minion") &&
	resource.invite == "valid"
};

// A join with an already-used invite is denied, whatever its tag.
@id("forbid-node-join-used-invite")
forbid (
	principal,
	action == Action::"node.join",
	resource is Resource
)
when {
	resource has invite &&
	resource.invite == "used"
};
