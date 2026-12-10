// Fleet redaction pass (spec 011 design decision 4; PRD E13-S02): the one module lives in aux-sdk (card t_aa1a14ce, K2).
// v1.1.0 R1: re-exported by package name; a relative "../../aux-sdk/src/..." path breaks in the installed bundle.
export { REDACTED, redactForFleet, type Redacted } from "@trellis/aux-sdk";
