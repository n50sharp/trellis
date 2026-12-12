//go:build windows

// Package nodeexe holds the one constant trellis-priv shares with the core: where the pinned Node runtime lives.
// It imports nothing on purpose (v1.2.0 H5, R206/R207): trellis-priv runs as root/SYSTEM and used to import
// internal/proc just for this path, which linked NATS, Tailscale and SQLite into it.
package nodeexe

// Path is the pinned Node runtime shipped with the core.
const Path = `C:\Program Files\Trellis\bin\node.exe`
