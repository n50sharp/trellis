// v1.0.8 install fix: pi-schema's compile for packages that do not depend on pi-schema themselves (mission's
// learn/source/schema_fit.ts). Import this file by its path; the bare name below resolves from @trellis/tools in dev
// (tools/node_modules) and from the hoisted root node_modules in the installed bundle. Never import a file inside
// another package's node_modules by path: the bundle lays node_modules out differently and aux will not start.
export { compile, type Validator } from "@earendil-works/pi-schema";
