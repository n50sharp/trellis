//go:build windows

package main

import (
	"context"
	"fmt"
	"io"

	"golang.org/x/sys/windows/svc"

	"trellis.dev/core/internal/priv"
)

type winSvc struct {
	run func(ctx context.Context) error
}

func (w winSvc) Execute(_ []string, req <-chan svc.ChangeRequest, st chan<- svc.Status) (bool, uint32) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- w.run(ctx) }()
	st <- svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
	for {
		select {
		case r := <-req:
			if r.Cmd == svc.Stop || r.Cmd == svc.Shutdown {
				st <- svc.Status{State: svc.StopPending}
				cancel()
				return false, 0
			}
		case <-done:
			return false, 1
		}
	}
}

func runServe(ctx context.Context, c common, stderr io.Writer) int {
	if c.ownerSID == "" || c.root == "" || c.homesDir == "" || c.auxRoot == "" {
		fmt.Fprintln(stderr, "trellis-priv serve: --owner-sid, --root, --homes-dir and --aux-root are required")
		return 2
	}
	name := c.pipe
	if name == "" {
		name = priv.PipeName(c.ownerSID)
	}
	l, err := priv.ListenPipe(name, c.ownerSID)
	if err != nil {
		fmt.Fprintf(stderr, "trellis-priv serve: %v\n", err)
		return 1
	}
	procs, policy := newLaunchOps(c)
	ops := priv.SystemOps{Root: c.root, HomesDir: c.homesDir, OwnerSID: c.ownerSID}
	procs.password = func(a string) (string, error) { return ops.ResetPassword(context.Background(), a) }
	srv := &priv.Server{Root: c.root, OwnerID: c.ownerSID, PeerOf: priv.PipePeer, Audit: auditLog(stderr), Procs: procs, Policy: policy, Ops: ops}
	serve := func(ctx context.Context) error { return srv.ServePipe(ctx, l) }
	if isSvc, _ := svc.IsWindowsService(); isSvc {
		if err := svc.Run("TrellisPriv", winSvc{run: serve}); err != nil {
			fmt.Fprintf(stderr, "trellis-priv serve: %v\n", err)
			return 1
		}
		return 0
	}
	if err := serve(ctx); err != nil {
		fmt.Fprintf(stderr, "trellis-priv serve: %v\n", err)
		return 1
	}
	return 0
}
