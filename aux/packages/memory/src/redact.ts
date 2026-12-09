// Fleet redaction pass (spec 011 design decision 4; PRD E13-S02): the one module lives in aux-sdk (card t_aa1a14ce, K2).
export { REDACTED, redactForFleet } from "../../aux-sdk/src/redact.ts";
export type { Redacted } from "../../aux-sdk/src/redact.ts";
