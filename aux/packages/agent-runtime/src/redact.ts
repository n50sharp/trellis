// Credential redaction for compaction and handover input (E19-S04): the one module lives in aux-sdk (card t_aa1a14ce, K2).
// v1.2.0 N11: loop.ts, fast_privacy.ts and index.ts import it from @trellis/aux-sdk now. This shim is left only for
// background/handover_job.ts and helpers.test.ts (outside card N11's files); delete it once they import @trellis/aux-sdk.
export { REDACTED, redactSecrets } from "../../aux-sdk/src/redact.ts";
