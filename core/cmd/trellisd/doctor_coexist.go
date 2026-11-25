// Spec 013 design decision 8, PRD E34-S01: doctor check for neighbour services (coexist.json next to
// core.toml) and the audit that every Trellis identifier carries the trellis prefix.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"trellis.dev/core/internal/accounts"
	"trellis.dev/core/internal/fleetd"
	"trellis.dev/core/internal/realm"
)

type coexistNeighbour struct {
	Name     string `json:"name"`
	Health   string `json:"health_url"`
	Unit     string `json:"unit"`
	UserUnit bool   `json:"user_unit"`
	Port     int    `json:"port"`
}

// coexistUnitActive is a variable so tests can fake the service manager.
var coexistUnitActive = func(unit string, user bool) bool {
	if runtime.GOOS == "windows" {
		out, _ := exec.Command("sc", "query", unit).Output()
		return strings.Contains(string(out), "RUNNING")
	}
	args := []string{"is-active", "--quiet", unit}
	if user {
		args = append([]string{"--user"}, args...)
	}
	return exec.Command("systemctl", args...).Run() == nil
}

// coexistIdentifiers are the names Trellis creates; every one must start with trellis / Trellis.
func coexistIdentifiers() []string {
	return []string{
		"trellis-boot.service", "TrellisBoot", accounts.OSUserPrefix,
		fleetd.Hostname(realm.RoleOverlord, "h"), fleetd.Hostname(realm.RoleMinion, "h"),
		"/opt/trellis", "/var/lib/trellis", "/etc/trellis", `C:\Program Files\Trellis`, `C:\ProgramData\Trellis`, "tag:trellis-overlord",
	}
}

func coexistPath(coreConfig string) string {
	return filepath.Join(filepath.Dir(coreConfig), "coexist.json")
}

// auditIdentifiers returns the identifiers that lack the trellis prefix.
func auditIdentifiers(ids []string) (bad []string) {
	for _, id := range ids {
		leaf := id[strings.LastIndexAny(id, `/\:`)+1:] // dirs and tags: the last element
		if !strings.HasPrefix(strings.ToLower(leaf), "trellis") {
			bad = append(bad, id)
		}
	}
	return bad
}

// checkCoexist reports the neighbour services; shown=false keeps the check out of the JSON.
func checkCoexist(coreConfig string) (c doctorCheck, shown bool) {
	c = doctorCheck{Name: "coexist", OK: true, Detail: "no neighbours listed"}
	var problems []string
	if bad := auditIdentifiers(coexistAuditIDs()); len(bad) > 0 {
		problems = append(problems, fmt.Sprintf("identifiers without the trellis prefix: %v", bad))
	}
	exists := false
	var list struct {
		Neighbours []coexistNeighbour `json:"neighbours"`
	}
	if b, err := os.ReadFile(coexistPath(coreConfig)); err == nil {
		exists = true
		if err := json.Unmarshal(b, &list); err != nil {
			problems = append(problems, "coexist.json: "+err.Error())
		}
	}
	for _, n := range list.Neighbours {
		if n.Health != "" && !coexistHealthy(n.Health) {
			problems = append(problems, n.Name+": health_url not answering 2xx")
		}
		if n.Unit != "" && !coexistUnitActive(n.Unit, n.UserUnit) {
			problems = append(problems, n.Name+": unit "+n.Unit+" not active")
		}
		if n.Port > 0 {
			if conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", n.Port), 3*time.Second); err != nil {
				problems = append(problems, fmt.Sprintf("%s: port %d no longer bound", n.Name, n.Port))
			} else {
				conn.Close()
			}
		}
	}
	if len(list.Neighbours) > 0 {
		c.Detail = fmt.Sprintf("%d neighbours green", len(list.Neighbours))
	}
	if len(problems) > 0 {
		c.OK, c.Detail = false, strings.Join(problems, "; ")
		c.Fix = "start the failing neighbour again, or rename the Trellis identifier so it starts with trellis (docs/coexist.md)"
	}
	return c, exists || !c.OK // no file and nothing wrong stays out of the JSON (existing 3-check pins)
}

func coexistAuditIDs() []string { return append(coexistIdentifiers(), coexistExtraIDs...) }

// coexistExtraIDs lets tests add an identifier to the audit.
var coexistExtraIDs []string

func coexistHealthy(url string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return false
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return false
	}
	resp.Body.Close()
	return resp.StatusCode/100 == 2
}
