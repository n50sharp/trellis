//go:build linux

package main

import (
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"strconv"

	"trellis.dev/core/internal/priv"
)

func runServe(ctx context.Context, c common, stderr io.Writer) int {
	if c.ownerUID <= 0 || c.root == "" || c.homesDir == "" || c.auxRoot == "" {
		fmt.Fprintln(stderr, "trellis-priv serve: --owner-uid (a normal user), --root, --homes-dir and --aux-root are required")
		return 2
	}
	procs, policy := newLaunchOps(c)
	srv := &priv.Server{
		Root: c.root, OwnerID: strconv.Itoa(c.ownerUID), PeerOf: priv.UnixPeer, Audit: auditLog(stderr),
		Ops: priv.SystemOps{Root: c.root, HomesDir: c.homesDir, OwnerUID: c.ownerUID}, Procs: procs, Policy: policy,
	}
	switch {
	case c.systemd: // one long-running helper: the agents it starts are its children
		if os.Getenv("LISTEN_FDS") != "1" {
			fmt.Fprintln(stderr, "trellis-priv serve --systemd: no socket passed by systemd")
			return 2
		}
		l, err := net.FileListener(os.NewFile(3, "systemd-socket"))
		if err != nil {
			fmt.Fprintf(stderr, "trellis-priv serve: %v\n", err)
			return 1
		}
		if err := srv.Serve(ctx, l); err != nil {
			fmt.Fprintf(stderr, "trellis-priv serve: %v\n", err)
			return 1
		}
		return 0
	case c.stdio:
		conn, err := net.FileConn(os.Stdin)
		if err != nil {
			fmt.Fprintf(stderr, "trellis-priv serve: stdin is not a socket: %v\n", err)
			return 1
		}
		srv.Handle(ctx, conn)
		return 0
	case c.socket != "":
		_ = os.Remove(c.socket)
		l, err := net.Listen("unix", c.socket)
		if err != nil {
			fmt.Fprintf(stderr, "trellis-priv serve: %v\n", err)
			return 1
		}
		_ = os.Chmod(c.socket, 0o600)
		_ = os.Chown(c.socket, c.ownerUID, -1)
		if err := srv.Serve(ctx, l); err != nil {
			fmt.Fprintf(stderr, "trellis-priv serve: %v\n", err)
			return 1
		}
		return 0
	}
	fmt.Fprintln(stderr, "trellis-priv serve: give --systemd (socket activation), --stdio or --socket PATH")
	return 2
}
