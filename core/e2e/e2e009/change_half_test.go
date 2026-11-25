//go:build e2e && privileged

// Change half of e2e009 scenario 6 (specs/011-mission-changes-code scenario 9, the exit test's automated
// companion): helpers shared by the Linux scenario and the Windows lane. The app is only ever the env origin; the
// driver skill name comes from the mission spec.
package e2e009_test

import (
	"encoding/json"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

// changeHalfOn is true unless TRELLIS_E2E_CHANGE_HALF=0 (T152: default on).
func changeHalfOn() bool { return strings.TrimSpace(os.Getenv("TRELLIS_E2E_CHANGE_HALF")) != "0" }

// skillPresentOn reports whether skill <name> (a SKILL.md under a skills directory) exists on the Linux box.
func skillPresentOn(box *lxdBox, name string) bool {
	if box == nil || name == "" || strings.ContainsAny(name, " /'\"") {
		return false
	}
	out, err := box.exec("sh", "-c", "find /var/lib /root /home /opt /etc -type f -path '*/skills/"+name+"/SKILL.md' 2>/dev/null | head -n 1")
	return err == nil && strings.TrimSpace(out) != ""
}

// waitSkillOn waits until the skill is on the box (adopted by pull, or pushed by the rollout).
func waitSkillOn(t *testing.T, box *lxdBox, name string, d time.Duration) {
	t.Helper()
	waitUntil(t, d, "driver skill "+name+" present on the minion", func() bool { return skillPresentOn(box, name) })
}

// changeVersion is the memory version the latest mission_change payload carries (0 when absent).
func changeVersion(payloads []json.RawMessage) int {
	v := 0
	for _, p := range payloads {
		var m struct {
			Version json.Number `json:"version"`
		}
		if json.Unmarshal(p, &m) == nil {
			if n, err := strconv.Atoi(m.Version.String()); err == nil && n > v {
				v = n
			}
		}
	}
	return v
}

// memoryVersionReached waits until a mission_change on the overlord ledger carries a version >= want.
func (r *run) memoryVersionReached(t *testing.T, want int, d time.Duration) {
	t.Helper()
	waitUntil(t, d, "memory version reached", func() bool {
		var ps []json.RawMessage
		for _, ev := range r.missionEvents(t, r.rig.ov, "mission_change") {
			ps = append(ps, json.RawMessage(ev.Payload))
		}
		return changeVersion(ps) >= want
	})
}

// driverSkillName is the skill the scripted model creates (see missionScript.driverSkillName).
func (r *run) driverSkillName() string { return "driver-" + strings.ToLower(r.rig.mission.AppID) }
