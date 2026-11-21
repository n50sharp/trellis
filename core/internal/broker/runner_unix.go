//go:build !windows

package broker

// Linux command table of the runner (plan decision 4): the same fixed paths as DefaultCommands.

import "time"

// Per-op timeouts on Linux.
const (
	ServiceRestartTimeout = 90 * time.Second
	PkgInstallTimeout     = 300 * time.Second
)

func platformCommands() Commands {
	return Commands{
		OpFSWriteOutside: {Timeout: 10 * time.Second},
		OpServiceRestart: {Path: "/usr/bin/systemctl", Timeout: ServiceRestartTimeout, Argv: func(a any) ([]string, error) {
			return []string{"restart", a.(ServiceRestartArgs).Name}, nil
		}},
		OpPkgInstall: {Path: "/usr/bin/apt-get", Timeout: PkgInstallTimeout, Env: []string{"DEBIAN_FRONTEND=noninteractive"},
			Argv: func(a any) ([]string, error) {
				p := a.(PkgInstallArgs)
				name := p.Name
				if p.Version != "" {
					name += "=" + p.Version
				}
				return []string{"install", "-y", "--no-install-recommends", "--", name}, nil
			}},
		OpExecRaw: {},
	}
}

func platformEnv() []string {
	return []string{"PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C", "LC_ALL=C"}
}

func platformRunner(trust *TrustStore, nodeID string, deny []string, used *UsedGrants) Runner {
	return &ExecRunner{Trust: trust, NodeID: nodeID, DenyRoots: deny, Used: used}
}
