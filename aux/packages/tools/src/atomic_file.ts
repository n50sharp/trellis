// R113g: the one safe save for every state file. R162: the code moved to @trellis/aux-sdk (every aux package depends on
// it, so mission and aux-node can use it without a relative import into another package); this file keeps the old
// import path working for the tools package and its callers.
export {
  atomicWriteFile,
  atomicWriteFileSync,
  atomicWriteJson,
  atomicWriteJsonSync,
  renameWithRetry,
  renameWithRetrySync,
  type AtomicJsonOptions,
  type AtomicWriteOptions,
} from "@trellis/aux-sdk";
