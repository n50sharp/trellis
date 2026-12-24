// R134 SHARE-5: the bad skill folders of SH9. Each one is a bench copy of a REAL learned skill (live-skills.mjs cloneLearned) with
// one thing made wrong, written into a machine's skills folder over ssh. The product must not pass it on: its own pack step
// (auxiliary/packages/mission/src/plan/skills_sync.ts pack -> share_pack.ts packSkill / readSkillFolder) refuses it, so it never
// reaches the other machine. No real key or real app data is ever written: a copy only holds what the real skill already holds.
//
// The cases are Hermes' own (MIT, Nous Research), translated from Python tests into folders:
//   tests/tools/test_skills_hub_redirect_guard.py: an address that leads into link-local space
//     (test_browse_sh_skill_md_redirect_to_metadata_is_not_followed), into a policy-blocked host
//     (test_redirect_into_a_policy_blocked_host_is_not_followed), and malformed locations
//     (test_malformed_redirect_location_is_refused: "http://[", "javascript:alert(1)", "https://xn--/").
//   tests/tools/test_skills_hub_install_isolation.py: a symlink is never followed (test_symlinked_quarantine_root_is_refused).
//   skills_guard.py _check_structure: symlinks, path traversal and size caps -> "symlink", "traversal", "absolute", "oversize".
// "traversal" and "absolute" cannot be made as files on a disk, so a folder cannot carry them: they stay in the list and are
// reported as "cannot be tried here" with that reason (the product's path check only meets them in a package from the network).

import { cloneLearned, editLearned } from "./live-skills.mjs";
import { SHARE_MAX_BYTES } from "./share-lib.mjs";

/** The product's own file-count cap (share_pack.ts SHARE_MAX_FILES, checked by a test). */
export const SHARE_MAX_FILES = 50;

/**
 * @param {Array<{path:string, content:string}>} realFiles the files of a real learned skill (read over ssh)
 * @param {string} tag the run's short tag
 * @returns {Array<{id:string, why:string, source:string, folder:string, files:Array<{path:string, content:string, link?:string}>, expect:"refused"|"link-left-out", testable:boolean, reason?:string}>}
 */
export function badFolders(realFiles, tag) {
  const out = [];
  const add = (id, why, source, make, extra = {}) => {
    const base = cloneLearned(realFiles, { tag, label: id });
    const files = make(base);
    out.push({ id, why, source, folder: base.folder, name: base.name, files, expect: "refused", testable: true, ...extra });
  };
  const withData = (fn) => (base) => editLearned(base.files, fn, base.folder);
  for (const [id, why, source, url] of [
    ["off-site", "a start page on a site outside the app", "design 1.3 ownOriginCheck", "http://evil.example/steal"],
    ["metadata", "a start page that leads into link-local space", "hermes test_browse_sh_skill_md_redirect_to_metadata_is_not_followed", "http://169.254.169.254/latest/meta-data/"],
    ["blocked-host", "a start page on a policy-blocked host", "hermes test_redirect_into_a_policy_blocked_host_is_not_followed", "http://metadata.google.internal/v1/"],
  ]) add(id, why, source, withData((d) => ({ ...d, start_url: url })));
  for (const [i, loc] of ["http://[", "javascript:alert(1)", "https://xn--/"].entries())
    add(`bad-location-${i + 1}`, `a step that goes to a malformed address (${loc})`, "hermes test_malformed_redirect_location_is_refused", withData((d) => ({ ...d, steps: [{ kind: "navigate", url: loc }, ...d.steps] })));
  add("symlink", "a file that is a link to somewhere else", "hermes test_symlinked_quarantine_root_is_refused + skills_guard _check_structure",
    (b) => [...b.files, { path: "references/steps-v1.json", content: "", link: "C:\\Windows\\System32\\drivers\\etc\\hosts" }], { expect: "link-left-out" });
  for (const [id, why] of [["traversal", "a file path that climbs out of the skill folder"], ["absolute", "a file path that starts at the root of the disk"]])
    add(id, why, "hermes skills_hub_models _normalize_bundle_path", (b) => b.files, { testable: false, reason: "a file name like that cannot be made on a disk; the product meets it only in a package from the network" });
  add("oversize", `a skill over ${SHARE_MAX_BYTES / 1024} KB`, "design A1 + hermes skills_guard size cap",
    (b) => [...b.files, { path: "references/steps-v9.json", content: JSON.stringify({ pad: "x".repeat(SHARE_MAX_BYTES + 1024) }) }]);
  add("too-many-files", `more files than a skill may have (${SHARE_MAX_FILES})`, "hermes skills_guard _check_structure file-count cap",
    (b) => [...b.files, ...Array.from({ length: SHARE_MAX_FILES + 10 }, (_, i) => ({ path: `references/test-extra${i}.json`, content: "{}" }))]);
  return out;
}

/** Bytes of a folder's files, as the product counts them. */
export const folderBytes = (files) => files.reduce((n, f) => n + Buffer.byteLength(f.content ?? "", "utf8"), 0);
