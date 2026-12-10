// SKILL.md frontmatter YAML-subset parser. v1.1.0 R1: the code moved to @trellis/aux-sdk (aux-sdk/src/yaml.ts) so
// @trellis/tools can import it by package name (tools cannot import skills: skills depends on tools). Re-exported here so
// every importer of this file and of @trellis/skills is unchanged. One source: edit aux-sdk/src/yaml.ts, never copy it.
export { parseYaml, splitFrontmatter, YamlError, type SplitFile, type YamlValue } from "@trellis/aux-sdk";
