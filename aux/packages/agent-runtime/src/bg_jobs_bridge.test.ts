// v1.1.1 D2 (research/v1.1-memory-skills/05-v1.1.1-design.md section 0, "Found while designing"): @trellis/agent-runtime runs
// only flat src/*.test.ts, so the background job tests under src/background/jobs/ never ran. This bridge imports them so
// `node --test src/*.test.ts` runs them (the sub_agent.test.ts / prefix_stable.test.ts pattern). migrate_profile.test.ts is
// already imported by prefix_stable.test.ts.
import "./background/jobs/skill_health.test.ts";
import "./background/jobs/failure_notes.test.ts";
import "./background/jobs/health_rollback.test.ts";
