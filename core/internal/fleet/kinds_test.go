package fleet

import (
	"bytes"
	"io/fs"
	"os"
	"path/filepath"
	"testing"
)

// The embedded copy under core/internal/fleet/schema must equal schema/v1/fleet byte for byte.
func TestEmbeddedSchemaMatchesRepo(t *testing.T) {
	repo := filepath.Join("..", "..", "..", "schema", "v1", "fleet")
	seen := map[string]bool{}
	err := fs.WalkDir(schemaFS, "schema", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel := p[len("schema/"):]
		seen[rel] = true
		emb, err := fs.ReadFile(schemaFS, p)
		if err != nil {
			return err
		}
		disk, err := os.ReadFile(filepath.Join(repo, filepath.FromSlash(rel)))
		if err != nil {
			t.Errorf("%s: missing in schema/v1/fleet: %v", rel, err)
			return nil
		}
		if !bytes.Equal(normalizeEOL(emb), normalizeEOL(disk)) {
			t.Errorf("%s: embedded copy differs from schema/v1/fleet", rel)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	err = filepath.WalkDir(repo, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel, _ := filepath.Rel(repo, p)
		if !seen[filepath.ToSlash(rel)] {
			t.Errorf("%s: in schema/v1/fleet but not embedded", rel)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func normalizeEOL(b []byte) []byte { return bytes.ReplaceAll(b, []byte("\r\n"), []byte("\n")) }

func TestKindTable(t *testing.T) {
	k := DefaultKinds()
	want := map[string]struct{ dir, origin, subject, scope, payload string }{
		"hello":            {DirM2O, OriginC, "trellis.v1.m.<id>.evt.hello", "none", "payloads/hello.json"},
		"heartbeat":        {DirM2O, OriginC, "trellis.v1.m.<id>.evt.heartbeat", "none", "payloads/heartbeat.json"},
		"heartbeat.reply":  {DirO2M, OriginC, "_INBOX.<id>", "none", "payloads/heartbeat.reply.json"},
		"realm.announce":   {DirSYS, OriginC, "trellis.v1.sys.realm", "none", "payloads/realm.announce.json"},
		"node.ping":        {DirO2M, OriginC, "trellis.v1.m.<id>.cmd.node.ping", "view", "payloads/node.ping.json"},
		"scope.set":        {DirO2M, OriginC, "trellis.v1.m.<id>.cmd.scope.set", "none", "payloads/scope.set.json"},
		"cred.renew":       {DirM2O, OriginC, "trellis.v1.m.<id>.req.cred.renew", "none", "payloads/cred.renew.json"},
		"cred.renew.reply": {DirO2M, OriginC, "_INBOX.<id>", "none", "payloads/cred.renew.reply.json"},
		"key.rotate":       {DirM2O, OriginC, "trellis.v1.m.<id>.req.key.rotate", "none", "payloads/key.rotate.json"},
		"key.rotate.reply": {DirO2M, OriginC, "_INBOX.<id>", "none", "payloads/key.rotate.reply.json"},
		"sys.revoke":       {DirO2ALL, OriginC, "trellis.v1.all.sys.revoke", "none", "payloads/sys.revoke.json"},
		"node.pause":       {DirO2M, OriginC, "trellis.v1.m.<id>.cmd.node.pause", "pause_kill", "payloads/node.pause.json"},
		"node.resume":      {DirO2M, OriginC, "trellis.v1.m.<id>.cmd.node.resume", "pause_kill", "payloads/node.resume.json"},
		"node.kill":        {DirO2M, OriginC, "trellis.v1.m.<id>.cmd.node.kill", "pause_kill", "payloads/node.kill.json"},
		"node.restart":     {DirO2M, OriginC, "trellis.v1.m.<id>.cmd.node.restart", "pause_kill", "payloads/node.restart.json"},
		// a delivery TO the node needs no work scope (a view-only minion must still receive it)
		"obj.chunk":    {DirO2M, OriginC, "trellis.v1.m.<id>.cmd.obj.chunk", "none", "payloads/obj.chunk.json"},
		"obj.done":     {DirO2M, OriginC, "trellis.v1.m.<id>.cmd.obj.done", "none", "payloads/obj.done.json"},
		"obj.up.chunk": {DirM2O, OriginC, "trellis.v1.m.<id>.evt.obj.chunk", "work", "payloads/obj.chunk.json"},
		"obj.up.done":  {DirM2O, OriginC, "trellis.v1.m.<id>.evt.obj.done", "work", "payloads/obj.done.json"},
		"obj.ready":    {DirLocal, OriginC, "local.obj.ready", "none", "payloads/obj.ready.json"},
		// live kinds (design 4 and 10): plain NATS, signed live header
		"live.frame":    {DirM2O, OriginX, "trellis.v1.m.<id>.live.frame.<pane>", "view", "payloads/live.frame.json"},
		"live.overlay":  {DirM2O, OriginX, "trellis.v1.m.<id>.live.overlay.<pane>", "view", "payloads/live.overlay.json"},
		"live.withheld": {DirM2O, OriginX, "trellis.v1.m.<id>.live.overlay.<pane>", "view", "payloads/live.withheld.json"},
		"live.watch":    {DirO2M, OriginX, "trellis.v1.m.<id>.live.watch", "view", "payloads/live.watch.json"},
		"live.lease":    {DirO2M, OriginC, "trellis.v1.m.<id>.live.lease", "work", "payloads/live.lease.json"},
		"live.input":    {DirO2M, OriginC, "trellis.v1.m.<id>.live.input", "work", "payloads/live.input.json"},
		// mission kinds (design 4): ledger push (C), E31 task run (X, work scope), log.tail (X, view)
		"ledger.batch": {DirM2O, OriginC, "trellis.v1.m.<id>.mem.ledger", "none", "payloads/ledger.batch.json"},
		"ledger.ack":   {DirO2M, OriginC, "_INBOX.<id>", "none", "payloads/ledger.ack.json"},
		// bk1d: a minion restored from an older backup takes its own events back (req.> is in its publish permissions)
		"ledger.fetch":       {DirM2O, OriginC, "trellis.v1.m.<id>.req.ledger.fetch", "none", "payloads/ledger.fetch.json"},
		"ledger.fetch.reply": {DirO2M, OriginC, "_INBOX.<id>", "none", "payloads/ledger.fetch.reply.json"},
		"task.assign":        {DirO2M, OriginX, "trellis.v1.m.<id>.cmd.task.assign", "work", "payloads/task.assign.json"},
		"task.cancel":        {DirO2M, OriginX, "trellis.v1.m.<id>.cmd.task.cancel", "work", "payloads/task.cancel.json"},
		"task.claim":         {DirM2O, OriginX, "trellis.v1.m.<id>.evt.task.claim", "work", "payloads/task.claim.json"},
		"task.progress":      {DirM2O, OriginX, "trellis.v1.m.<id>.evt.task.progress", "work", "payloads/task.progress.json"},
		"task.result":        {DirM2O, OriginX, "trellis.v1.m.<id>.evt.task.result", "work", "payloads/task.result.json"},
		"task.blocked":       {DirM2O, OriginX, "trellis.v1.m.<id>.evt.task.blocked", "work", "payloads/task.blocked.json"},
		"log.tail":           {DirO2M, OriginX, "trellis.v1.m.<id>.req.log.tail", "view", "payloads/log.tail.json"},
		"log.tail.reply":     {DirM2O, OriginX, "_INBOX.<id>", "view", "payloads/log.tail.reply.json"},
		// fleet memory and T1 change proposals (X, work scope)
		"memory.propose": {DirM2O, OriginX, "trellis.v1.m.<id>.req.memory.propose", "work", "payloads/memory.propose.json"},
		"memory.pull":    {DirM2O, OriginX, "trellis.v1.m.<id>.req.memory.pull", "work", "payloads/memory.pull.json"},
		"memory.items":   {DirO2M, OriginX, "trellis.v1.m.<id>.cmd.memory.items", "work", "payloads/memory.items.json"},
		"change.propose": {DirM2O, OriginX, "trellis.v1.m.<id>.req.change.propose", "work", "payloads/change.propose.json"},
		"mission.mode":   {DirO2M, OriginX, "trellis.v1.m.<id>.cmd.mission.mode", "work", "payloads/mission.mode.json"},
		"task.steer":     {DirO2M, OriginX, "trellis.v1.m.<id>.cmd.task.steer", "work", "payloads/task.steer.json"},
		// policy and update kinds
		"policy.bundle": {DirO2M, OriginC, "trellis.v1.m.<id>.cmd.policy.bundle", "none", "payloads/policy.bundle.json"},
		"update.offer":  {DirO2M, OriginX, "trellis.v1.m.<id>.cmd.update.offer", "work", "payloads/update.offer.json"},
		// terminal kinds
		"terminal.run": {DirO2M, OriginX, "trellis.v1.m.<id>.cmd.terminal.run", "work", "payloads/terminal.run.json"},
		"terminal.out": {DirM2O, OriginX, "trellis.v1.m.<id>.evt.terminal.out", "work", "payloads/terminal.out.json"},
	}
	if len(k.Names()) != len(want) {
		t.Fatalf("kinds = %v, want %d", k.Names(), len(want))
	}
	for name, w := range want {
		spec, ok := k.Lookup(name)
		if !ok {
			t.Fatalf("kind %q missing", name)
		}
		if spec.Direction != w.dir || spec.Origin != w.origin || spec.Subject != w.subject ||
			spec.Scope != w.scope || spec.Payload != w.payload {
			t.Errorf("%s = %+v, want %+v", name, spec, w)
		}
		if spec.schema == nil {
			t.Errorf("%s: payload schema not loaded", name)
		}
	}
	if spec, ok := k.Lookup("task.steer"); !ok || spec.Direction != "O2M" || spec.Origin != "X" || spec.Scope != "work" {
		t.Errorf("task.steer (spec 009 O10a) = %+v, %v; want O2M, origin X, scope work", spec, ok)
	}
	s, err := k.SubjectFor("heartbeat", "m1")
	if err != nil || s != "trellis.v1.m.m1.evt.heartbeat" {
		t.Errorf("SubjectFor = %q, %v", s, err)
	}
	if _, err := k.SubjectFor("heartbeat", ""); err == nil {
		t.Error("SubjectFor with empty id must fail for an <id> subject")
	}
	if _, err := k.SubjectFor("heartbeat", "a.b"); err == nil {
		t.Error("SubjectFor must refuse an id with a subject separator")
	}
	if s, err := k.SubjectFor("realm.announce", ""); err != nil || s != "trellis.v1.sys.realm" {
		t.Errorf("SubjectFor realm.announce = %q, %v", s, err)
	}
	if _, err := k.SubjectFor("nope", "m1"); err == nil {
		t.Error("SubjectFor unknown kind must fail")
	}
}

func TestLivePayloadSchemas(t *testing.T) {
	k := DefaultKinds()
	good := map[string]string{
		"live.frame": `{"pane_id":"p-1","seq":1,"t_ms":5,"profile":"full","source":"cdp","w":1280,"h":800,"css_w":1280,` +
			`"css_h":800,"scale":1,"scroll_x":0,"scroll_y":0,"quality":70,"step":0,"masked":0,"lease":{"state":"agent","holder":"agent"}}`,
		"live.withheld": `{"pane_id":"p-1","seq":2,"t_ms":9,"reason":"mask_unknown"}`,
		"live.overlay":  `{"item":"action","t_ms":9,"event_id":"e1","step":1,"actor":"agent","kind":"click","tier":"ax","point":{"x":1,"y":2},"summary":"Click Buy","secret":false,"irreversible":false,"result":"ok"}`,
		"live.watch":    `{"viewer_id":"v1","pane_id":"*","profile":"thumb","until":"2026-11-23T10:00:15Z"}`,
		"live.lease":    `{"pane_id":"p-1","op":"take_over","login":"owner@example","role":"owner"}`,
		"live.input":    `{"pane_id":"p-1","lease_id":"l1","login":"owner@example","seq":3,"sent_at":"2026-11-23T10:00:00Z","events":[{"type":"tap","x":3,"y":4}]}`,
	}
	for kind, body := range good {
		if err := k.ValidatePayload(kind, []byte(body)); err != nil {
			t.Errorf("%s: %v", kind, err)
		}
	}
	bad := map[string]string{
		"live.frame":    `{"pane_id":"p-1"}`,
		"live.withheld": `{"pane_id":"p-1","seq":2,"t_ms":9,"reason":"other"}`,
		"live.overlay":  `{"item":"popup","t_ms":1}`,
		"live.lease":    `{"pane_id":"p-1","op":"steal","login":"x","role":"owner"}`,
		"live.input":    `{"pane_id":"p-1","lease_id":"l1","login":"x","seq":3,"sent_at":"t","events":[{"type":"move","evil":1}]}`,
	}
	for kind, body := range bad {
		if err := k.ValidatePayload(kind, []byte(body)); err == nil {
			t.Errorf("%s: accepted %s", kind, body)
		}
	}
}

func TestLoadKindsRejectsBadTable(t *testing.T) {
	cases := map[string]string{
		"bad direction": `{"kinds":[{"kind":"a","subject":"s","direction":"UP","origin":"C","scope":"none","payload":"p.json"}]}`,
		"bad origin":    `{"kinds":[{"kind":"a","subject":"s","direction":"M2O","origin":"Z","scope":"none","payload":"p.json"}]}`,
		"duplicate":     `{"kinds":[{"kind":"a","subject":"s","direction":"M2O","origin":"C","scope":"none","payload":"p.json"},{"kind":"a","subject":"s","direction":"M2O","origin":"C","scope":"none","payload":"p.json"}]}`,
		"bad scope":     `{"kinds":[{"kind":"a","subject":"s","direction":"M2O","origin":"C","scope":"admin","payload":"p.json"}]}`,
		"no scope":      `{"kinds":[{"kind":"a","subject":"s","direction":"M2O","origin":"C","payload":"p.json"}]}`,
		"no schema":     `{"kinds":[{"kind":"a","subject":"s","direction":"M2O","origin":"C","scope":"none","payload":"missing.json"}]}`,
	}
	read := func(name string) ([]byte, error) {
		if name == "p.json" {
			return []byte(`{"type":"object"}`), nil
		}
		return nil, os.ErrNotExist
	}
	for name, table := range cases {
		if _, err := LoadKinds([]byte(table), read); err == nil {
			t.Errorf("%s: LoadKinds accepted a bad table", name)
		}
	}
}

func TestSprint9PayloadSchemas(t *testing.T) {
	k := DefaultKinds()
	ev := `{"seq":3,"event_id":"e3","node_id":"m1","ts":"2026-11-23T10:00:00Z","kind":"user_msg","principal":"agent:a",` +
		`"sensitivity":"secret","payload_hash":"sha256:aa","prev_hash":"sha256:bb","hash":"sha256:cc","withheld":true}`
	good := map[string]string{
		"ledger.batch":       `{"from_seq":3,"events":[` + ev + `]}`,
		"ledger.ack":         `{"acked_seq":3}`,
		"ledger.fetch":       `{"from_seq":6}`,
		"ledger.fetch.reply": `{"events":[` + ev + `],"more":true}`,
		"task.assign":        `{"task_id":"t1","run_id":"r1","body":{"instruction":"watch"},"skills":[],"caps":{},"request_id":"q1","mission_id":"m-1"}`,
		"mission.mode":       `{"mission_id":"m-1","minion":"n1","mode":"advisor","sop_names":[],"sop_allow":[],"set_by":"human:o","at":"2026-11-25T10:00:00Z","seq":4}`,
		"task.cancel":        `{"task_id":"t1","reason":"owner"}`,
		"task.claim":         `{"task_id":"t1","run_id":"r1","lease_expires":"2026-11-23T10:05:00Z"}`,
		"task.progress":      `{"task_id":"t1","run_id":"r1","text":"step 2"}`,
		"task.result":        `{"task_id":"t1","run_id":"r1","result_ref":"sha256:aa"}`,
		"task.blocked":       `{"task_id":"t1","run_id":"r1","block_reason":"cancelled"}`,
		"log.tail":           `{"since":"10m","level":"info"}`,
		"log.tail.reply":     `{"lines":[{"level":"info","msg":"x"}]}`,
	}
	for kind, body := range good {
		if err := k.ValidatePayload(kind, []byte(body)); err != nil {
			t.Errorf("%s: %v", kind, err)
		}
	}
	bad := map[string]string{
		"ledger.batch":       `{"from_seq":3,"events":[{"seq":3}]}`,
		"ledger.ack":         `{}`,
		"ledger.fetch":       `{"from_seq":"6"}`,
		"ledger.fetch.reply": `{"events":[{"seq":3}]}`,
		"task.assign":        `{"task_id":"t1","body":"x"}`,
		"task.cancel":        `{"task_id":"t1"}`,
		"task.claim":         `{"task_id":"t1","run_id":"r1"}`,
		"task.progress":      `{"task_id":"t1"}`,
		"task.result":        `{"task_id":"t1","run_id":"r1"}`,
		"task.blocked":       `{"task_id":"t1","run_id":"r1"}`,
		"log.tail":           `{"level":"loud"}`,
		"log.tail.reply":     `{"lines":"x"}`,
	}
	for kind, body := range bad {
		if err := k.ValidatePayload(kind, []byte(body)); err == nil {
			t.Errorf("%s: accepted %s", kind, body)
		}
	}
}
