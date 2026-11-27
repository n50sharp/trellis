// @trellis/memory: the A5 memory service library (node.db, projection, hybrid recall, embeddings, providers).
// Specification references:
// - docs/spec/03-architecture.md A5 (memory service), ADR-004 (stores) and "Scale"
// - docs/spec/05-design.md 3.4 (node.db tables), 6.1 (MemoryProvider, RecallQuery, VectorIndex)
// - docs/spec/01-prd.md E03-S01, E03-S02, E03-S03, E02-S09
// - schema/v1/aux-api.json bus memory.recall, memory.remember, history.search|grep|expand; methods memory.list;
//   transport aux_state
// Wiring into trellis-aux is T033; this package is a library tested in-package with fakes.

export const PACKAGE = "@trellis/memory";

export { openNodeDb, NodeDb, SCHEMA_VERSION } from "./db.ts";
export type { OpenOptions, NodeDbStatus, VectorStatus } from "./db.ts";

export {
  EmbeddingManager,
  HashEmbedder,
  l2normalise,
  quantizeInt8,
  REEMBED_BATCH,
  SqliteVectorIndex,
  vecTable,
} from "./embed.ts";
export type {
  Embedder,
  EmbedGuardNotice,
  EmbedGuardNoticeFn,
  EmbedLogFn,
  EmbedLogLevel,
  ReembedProgress,
} from "./embed.ts";

export { BertWordPieceTokenizer, DEFAULT_MAX_TOKENS } from "./tokenizer.ts";
export type { EncodedText, TokenizerConfigJson, TokenizerJson } from "./tokenizer.ts";

export {
  DEFAULT_LINUX_AUX_STATE,
  fetchModelFiles,
  findExistingModelDir,
  MINILM_SPEC,
  ModelFilesError,
  resolveModelDir,
  resolvePlatformStateDir,
  sha256FileSync,
  verifyModelFiles,
} from "./model-files.ts";
export type {
  FetchModelOptions,
  ModelErrorCode,
  ModelFileSpec,
  ModelSpec,
  ResolveModelDirOptions,
  VerifiedModelPaths,
} from "./model-files.ts";

export { DEFAULT_MINILM_BATCH, loadOnnxRuntime, MiniLmEmbedder } from "./minilm.ts";
export type { MiniLmLoadOptions } from "./minilm.ts";

export { configureEmbedder, parseMemoryEmbedderConfig } from "./config.ts";
export type {
  ConfigureEmbedderOptions,
  ConfigureEmbedderResult,
  EmbedderMode,
  MemoryEmbedderConfig,
  ResolvedMemoryEmbedderConfig,
} from "./config.ts";

export { applyEvent, applyEvents, defaultOriginOf, eventText, Projector } from "./projection.ts";
export type { ChunkSource, Origin, OriginFn, ProjectorOptions, ReadFn, SyncResult } from "./projection.ts";

export {
  cutToTokens,
  GREP_MAX_MATCHES,
  GREP_MAX_PATTERN,
  historyExpand,
  historyGrep,
  historySearch,
  listItems,
  recall,
  RECALL_WEIGHTS,
  STOPWORDS,
} from "./recall.ts";
export type {
  ExpandOptions,
  GrepMatch,
  HistoryGrepQuery,
  HistoryGroup,
  HistoryHit,
  HistorySearchQuery,
  ListedItem,
  ListQuery,
  RecallHit,
  RecallQuery,
  Scope,
  Sensitivity,
} from "./recall.ts";

export { allowAll, appendAndIndex, closeItem, MAX_ITEM_CHARS, remember } from "./remember.ts";
export type { AppendFn, RememberDeps, RememberInput, RememberResult, ScanFn, ScanResult } from "./remember.ts";

export { BuiltinProvider, ProviderRegistry } from "./providers.ts";
export type {
  BuiltinProviderOptions,
  EventRange,
  ExportFilter,
  MemCtx,
  MemoryInput,
  MemoryItem,
  MemoryItemRef,
  MemoryProvider,
  MergedHit,
  ProviderRecallQuery,
  RegistryOptions,
} from "./providers.ts";

export { estimateTokens, normaliseText } from "./text.ts";

// spec 011 stubs (T139)
export * from "./redact.ts";
export * from "./propose.ts";
export * from "./pull.ts";
export { selectEmbedder } from "./select-embedder.ts";
export type { EmbedderChoice, SelectEmbedderOptions, SelectedEmbedder } from "./select-embedder.ts";
