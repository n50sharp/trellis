// Trellis built-in no-bundle set (specs/007-m2-join-and-trust design decision 12; docs/spec/01-prd.md E26-S02;
// docs/spec/03-architecture.md 5.1 K4). Used when no policy bundle is configured or it does not load: a safe
// mode, not a crash. The hard line (hardline.cedar) still applies before this set.

// Agents may read, write, delete and execute inside their workspace at routine risk (1-3).
@id("nb-permit-agent-workspace")
permit (
	principal is Agent,
	action in [Action::"fs.read", Action::"fs.write", Action::"fs.delete", Action::"exec.run"],
	resource is Resource
)
when { resource.in_workspace && context.risk >= 1 && context.risk <= 3 };

// No network, no secrets and no escalation for any principal without a bundle.
@id("nb-forbid-net-secret-escalate")
forbid (
	principal,
	action in [Action::"net.request", Action::"secret.use", Action::"secret.read", Action::"os.escalate"],
	resource
);
