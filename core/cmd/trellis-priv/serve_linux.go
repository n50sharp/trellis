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
	if c.ownerUID <= 0 || c.root == "" || c.homesDir == "" {
		fmt.Fprintln(stderr, "trellis-priv serve: --owner-uid (a normal user), --root and --homes-dir are required")
		return 2
	}
	srv := &priv.Server{
		Root: c.root, OwnerID: strconv.Itoa(c.ownerUID), PeerOf: priv.UnixPeer, Audit: auditLog(stderr),
		Ops: priv.SystemOps{Root: c.root, HomesDir: c.homesDir, OwnerUID: c.ownerUID},
	}
	switch {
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
	fmt.Fprintln(stderr, "trellis-priv serve: give --stdio (systemd socket activation) or --socket PATH")
	return 2
}
