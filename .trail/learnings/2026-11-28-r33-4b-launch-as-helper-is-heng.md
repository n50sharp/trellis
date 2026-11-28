---
title: "R33 4b launch.as: helper is long-running, rebuilds the sandbox, rotates Windows passwords"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_8a537e11
cost: { minutes: 25, tokens: 292034 }
id: l-87e93cd7
scope: repo
status: active
src: agent
touches:
  - core/internal/priv/launch.go
  - core/cmd/trellisd/serve_proc.go
  - core/cmd/trellisd/helper_priv.go
  - core/internal/priv/client.go
  - core/internal/priv/protocol.go
  - core/internal/priv/server.go
  - core/internal/priv/ops_linux.go
  - core/internal/supervisor/supervisor.go
  - core/internal/supervisor/launch_linux.go
  - core/internal/supervisor/handles.go
---

Decided: (1) the helper is now ONE long-running process per owner (systemd socket Accept=no + serve --systemd, fd 3; Windows service as before), not one-per-connection: agents it starts are its children and must outlive a request. install.SystemdServiceUnit/SocketUnit changed accordingly (unit name trellis-priv-<uid>.service, no @ template). (2) launch.as never takes a command: priv.LaunchPolicy.Check pins argv[0]==configured node, argv[1] an absolute .js/.mjs/.cjs under --aux-root, cwd/HOME under the state dir, env allow-list (no NODE_*, LD_*), TRELLIS_CORE_SOCKET must be agent-<name>.sock. The SANDBOX IS BUILT BY THE HELPER (cmd/trellis-priv/launchops.go, sandbox.WrapExec + supervisor.Launcher with Credential), not by the core: the core's proc.buildSpec still wraps for its own use, so supervisor/remote.go recovers the plain argv from the wrapped spec (it starts at the 'nodeExe' after the last '--'). (3) Windows account password: NOT stored anywhere. SystemOps.ResetPassword sets a fresh random password with net user before each launch and holds it in memory for the logon (supervisor.Spec.Password). A DPAPI store was written first and dropped: more code, a secret at rest, nothing gained since the helper is LocalSystem. (4) process.stop/process.stat only for pids launch.as returned (Server.own set; an exited pid is forgotten so reuse is not ours). Supervisor polls process.stat every 500ms (remoteWait) because a child of the helper cannot be waited on by core. Ruled out: killing by pidfd from core (other uid, no identity), pause/resume under the helper (E_UNAVAILABLE). Helper children launch as supervisor Kind aux so the helper's launcher does not add a second TRELLIS_LAUNCH_ID over the core's. Watch out: core_size.sh counts ALL non-test Go in core/ (not just what trellisd links); trellisd is 49,983/50,000 on Windows, trellis-boot was already 618/600 before this card (still over). I freed lines by deleting dead Windows code (accounts_windows.go enumerateAccountRights, setProtectedAdminSecurity; boot loadOwnerKeys), found with golang.org/x/tools deadcode built for the host and run with GOOS=windows. NOT DONE (needs files outside owns): proc_linux.go listenOS does os.Chown(socket, agentUID) which a normal-user core cannot do, so an isolated agent cannot connect to its core socket yet; fix is a helper acl.apply on the socket (or a socket dir outside the state dir) in internal/proc. Also proc still wraps with the core's own sandbox probe, so the core must itself find bwrap/Landlock. Agent caps (cgroup) are not applied under the helper (AppliedCaps note says so).
