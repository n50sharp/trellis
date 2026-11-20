// Command probe measures core binary size and idle/peak RSS with tsnet,
// embedded NATS server (with JetStream), cedar-go, and modernc.org/sqlite linked.
//
// Specification references:
//   - docs/spec/03-architecture.md section 3.5 (Install and footprint targets)
//   - docs/spec/03-architecture.md section 14 (Spike L1)
package main

import (
	"database/sql"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"time"

	"github.com/cedar-policy/cedar-go"
	natsserver "github.com/nats-io/nats-server/v2/server"
	_ "modernc.org/sqlite"
	"tailscale.com/tsnet"
)

type probeOutput struct {
	OS           string `json:"os"`
	Arch         string `json:"arch"`
	BinaryBytes  int64  `json:"binary_bytes"`
	RSSBytesIdle int64  `json:"rss_bytes_idle"`
	PeakRSSBytes int64  `json:"peak_rss_bytes"`
	GoVersion    string `json:"go_version"`
}

func main() {
	idle := flag.Duration("idle", 15*time.Second, "idle duration before reading RSS")
	flag.Parse()

	if err := run(*idle); err != nil {
		fmt.Fprintf(os.Stderr, "probe: %v\n", err)
		os.Exit(1)
	}
}

func run(idle time.Duration) error {
	tmpDir, err := os.MkdirTemp("", "trellis-l1-probe-*")
	if err != nil {
		return fmt.Errorf("create temp dir: %w", err)
	}
	defer os.RemoveAll(tmpDir)

	if err := exerciseSQLite(filepath.Join(tmpDir, "probe.db")); err != nil {
		return fmt.Errorf("sqlite: %w", err)
	}
	if err := exerciseCedar(); err != nil {
		return fmt.Errorf("cedar: %w", err)
	}

	ns, err := startEmbeddedNATS(filepath.Join(tmpDir, "nats"))
	if err != nil {
		return fmt.Errorf("nats: %w", err)
	}
	defer func() {
		ns.Shutdown()
		ns.WaitForShutdown()
	}()

	// Construct tsnet.Server without starting it (no network activity) and
	// reference it via a non-constant runtime path so the linker retains tsnet.
	tsSrv := &tsnet.Server{
		Dir:       filepath.Join(tmpDir, "tsnet"),
		Hostname:  "trellis-l1-probe",
		Ephemeral: true,
	}
	if got := retainTSNet(tsSrv, os.Getenv("TRELLIS_L1_START_TSNET")); got == "" {
		return fmt.Errorf("tsnet server hostname unexpectedly empty")
	}

	time.Sleep(idle)

	exePath, err := os.Executable()
	if err != nil {
		return fmt.Errorf("os.Executable: %w", err)
	}
	exeInfo, err := os.Stat(exePath)
	if err != nil {
		return fmt.Errorf("stat executable %s: %w", exePath, err)
	}

	rssIdle, peakRSS, err := readProcessMemory()
	if err != nil {
		return fmt.Errorf("read process memory: %w", err)
	}

	out := probeOutput{
		OS:           runtime.GOOS,
		Arch:         runtime.GOARCH,
		BinaryBytes:  exeInfo.Size(),
		RSSBytesIdle: rssIdle,
		PeakRSSBytes: peakRSS,
		GoVersion:    runtime.Version(),
	}
	enc := json.NewEncoder(os.Stdout)
	if err := enc.Encode(out); err != nil {
		return fmt.Errorf("encode output: %w", err)
	}
	return nil
}

func exerciseSQLite(dbPath string) error {
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		return err
	}
	defer db.Close()

	if _, err := db.Exec(`PRAGMA journal_mode = WAL;`); err != nil {
		return err
	}
	if _, err := db.Exec(`CREATE TABLE probe_rows (id INTEGER PRIMARY KEY, payload TEXT NOT NULL);`); err != nil {
		return err
	}

	tx, err := db.Begin()
	if err != nil {
		return err
	}
	stmt, err := tx.Prepare(`INSERT INTO probe_rows (id, payload) VALUES (?, ?)`)
	if err != nil {
		_ = tx.Rollback()
		return err
	}
	for i := 1; i <= 10000; i++ {
		if _, err := stmt.Exec(i, "trellis-l1-footprint-row"); err != nil {
			_ = stmt.Close()
			_ = tx.Rollback()
			return err
		}
	}
	if err := stmt.Close(); err != nil {
		_ = tx.Rollback()
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}

	var count int
	if err := db.QueryRow(`SELECT COUNT(*) FROM probe_rows`).Scan(&count); err != nil {
		return err
	}
	if count != 10000 {
		return fmt.Errorf("expected 10000 rows, got %d", count)
	}
	return nil
}

func exerciseCedar() error {
	const policySrc = `
@id("l1-permit-read")
permit(
	principal == Trellis::Agent::"coder",
	action == Trellis::Action::"read",
	resource == Trellis::Workspace::"default"
);
`
	list, err := cedar.NewPolicyListFromBytes("probe.cedar", []byte(policySrc))
	if err != nil {
		return err
	}
	if len(list) != 1 {
		return fmt.Errorf("expected 1 cedar policy, got %d", len(list))
	}
	ps := cedar.NewPolicySet()
	ps.Add("l1-permit-read", list[0])

	req := cedar.Request{
		Principal: cedar.NewEntityUID("Trellis::Agent", "coder"),
		Action:    cedar.NewEntityUID("Trellis::Action", "read"),
		Resource:  cedar.NewEntityUID("Trellis::Workspace", "default"),
		Context:   cedar.NewRecord(nil),
	}
	dec, _ := ps.IsAuthorized(cedar.EntityMap{}, req)
	if dec != cedar.Allow {
		return fmt.Errorf("expected cedar.Allow, got %v", dec)
	}
	return nil
}

func startEmbeddedNATS(storeDir string) (*natsserver.Server, error) {
	opts := &natsserver.Options{
		Host:      "127.0.0.1",
		Port:      -1,
		JetStream: true,
		StoreDir:  storeDir,
		NoLog:     true,
		NoSigs:    true,
	}
	ns, err := natsserver.NewServer(opts)
	if err != nil {
		return nil, err
	}
	go ns.Start()
	if !ns.ReadyForConnections(5 * time.Second) {
		ns.Shutdown()
		return nil, fmt.Errorf("embedded NATS server did not become ready within 5s")
	}
	if !ns.JetStreamEnabled() {
		ns.Shutdown()
		return nil, fmt.Errorf("embedded NATS JetStream not enabled")
	}
	return ns, nil
}

//go:noinline
func retainTSNet(srv *tsnet.Server, startToken string) string {
	// Never runs in the probe (startToken is empty), but keeps tsnet.Server
	// methods reachable across a non-constant condition so dead-code elimination
	// cannot strip the package.
	if startToken == "__trellis_l1_start_tsnet__" {
		_ = srv.Start()
		_, _ = srv.LocalClient()
		_ = srv.Close()
	}
	return srv.Hostname
}
