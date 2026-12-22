// Spec2Agent Control Plane 公共模块导出入口
export {
  ExitCodeRegistry,
  WireError,
  redactSecrets,
  type ErrorCode,
  type ErrorEnvelope,
  type ExitCodeEntry,
  type ExitRisk,
  type RetryableState,
  type WireErrorOptions,
} from "./core/exit-codes.js";
export {
  EnvelopeFormatter,
  resolveDegraded,
  type DegradedState,
  type EmitErrorParams,
  type EmitSuccessParams,
  type NdjsonRecord,
  type NdjsonRecordType,
  type OutputFormat,
  type OutputStreams,
  type SuccessEnvelope,
} from "./core/envelope.js";
export {
  assertWithinWorkdir,
  resolveRealPathWithSymlinks,
} from "./core/workdir-guard.js";
export { validateStoreId } from "./core/plugin-guard.js";
export { resolvePackageRoot } from "./core/package-root.js";
export { parseBridgeInput, validateSchema } from "./core/schema-validation.js";
export {
  CommandDispatcher,
  type CommandContext,
  type CommandDefinition,
  type CommandHandlerResult,
  type DispatchOutcome,
  type DispatcherOptions,
} from "./dispatcher/command-dispatcher.js";
export {
  extractPathFlagValues,
  parseGlobalFlags,
  redactArgv,
  type ParsedGlobalFlags,
} from "./dispatcher/flag-parser.js";
export {
  exitCodesCommand,
  registerExitCodesCommand,
  renderExitCodesTable,
} from "./cli/commands/exit-codes-cmd.js";
export {
  parseCommand,
  registerParseCommand,
} from "./cli/commands/parse-cmd.js";
export {
  readCodeCommand,
  registerReadCodeCommand,
} from "./cli/commands/read-code-cmd.js";
export {
  exportRagCommand,
  registerExportRagCommand,
} from "./cli/commands/export-rag-cmd.js";
export {
  ingestCommand,
  registerIngestCommand,
} from "./cli/commands/ingest-cmd.js";
export {
  kbSyncCommand,
  registerKbSyncCommand,
} from "./cli/commands/kb-sync-cmd.js";
export {
  packageCommand,
  registerPackageCommand,
} from "./cli/commands/package-cmd.js";
export { AnthropicSkillTemplateStrategy } from "./assets/packager/anthropic-skill-template.js";
export { EnterpriseSkillTemplateStrategy } from "./assets/packager/enterprise-skill-template.js";
export {
  SUPPORTED_AI_CLIENTS,
  buildClientImportManifests,
  getEmbeddedCliSkills,
  verifySkillMcpParity,
  type AiClientTarget,
  type ClientManifestFile,
  type EmbeddedCliSkillDescriptor,
  type SkillMcpParityReport,
} from "./assets/packager/client-manifests.js";
export {
  buildMcpServerConfigArtifact,
  buildSkillsBatchManifest,
} from "./assets/packager/mcp-bundle-builder.js";
export {
  extractToolsFromApiSpec,
  resolveLocalRef,
} from "./assets/packager/openapi-tool-extractor.js";
export { runPackagePipeline } from "./assets/packager/package-pipeline.js";
export {
  camelToSnake,
  normalizeToolName,
  slugifyApiName,
} from "./assets/packager/tool-name-normalizer.js";
export type {
  McpServerConfigArtifact,
  PackageRequest,
  PackageResult,
  PackagedArtifactDigest,
  PackagedToolParameter,
  PackagedToolSpec,
  SkillTemplateContext,
  SkillTemplateStrategy,
  SkillsBatchManifest,
} from "./assets/packager/types.js";
export {
  AdaptiveChunkingStrategy,
  DEFAULT_PREVIEW_LIMITS,
} from "./knowledge/chunker/adaptive-chunker.js";
export { ModuleAggregatedChunkingStrategy } from "./knowledge/chunker/module-aggregated-chunker.js";
export {
  splitOpenApiByEndpoints,
  splitOpenApiByModels,
} from "./knowledge/chunker/openapi-chunkers.js";
export {
  attachHintsToChunks,
  buildRetrievalHints,
} from "./knowledge/chunker/retrieval-hints.js";
export {
  splitByFunctions,
  splitByHeadings,
  splitParentChild,
  splitRecursively,
} from "./knowledge/chunker/text-chunkers.js";
export {
  estimateTokens,
  splitTextByTokenBudget,
} from "./knowledge/chunker/token-estimator.js";
export {
  LoopbackEmbeddingStrategy,
  assertLoopbackEmbeddingUrl,
} from "./knowledge/embedding/loopback-embedding-strategy.js";
export { NoopBm25EmbeddingStrategy } from "./knowledge/embedding/noop-bm25-embedding-strategy.js";
export {
  LocalOnnxEmbeddingStrategy,
  type LocalEmbeddingRuntime,
  type LocalOnnxEmbeddingOptions,
} from "./knowledge/embedding/local-onnx-embedding-strategy.js";
export { createRagEngineDriver } from "./knowledge/driver/driver-factory.js";
export { LocalSqliteFtsDriver } from "./knowledge/driver/local-sqlite-fts-driver.js";
export { WeKnoraLiteDriver } from "./knowledge/driver/weknora-lite-driver.js";
export { exportChromaBundle } from "./knowledge/exporter/chroma-exporter.js";
export { exportJsonlBundle } from "./knowledge/exporter/jsonl-exporter.js";
export { runExportRagPipeline } from "./knowledge/exporter/export-rag-pipeline.js";
export {
  CANONICAL_OUTPUT_ENGINES,
  OUTPUT_ENGINE_COUNT,
  OutputDriverRegistry,
  OutputEngineFactory,
  type DriverFactoryFn,
  type OutputWriteRequest,
  type OutputWriteResult,
  type VectorOutputDriver,
  type VectorOutputEngine,
} from "./knowledge/exporter/output-plugins/engine-factory.js";
export {
  DifyOutputPlugin,
  RagflowOutputPlugin,
  StaticSitePublishPlugin,
  type PlatformPushOptions,
  type PlatformPushResult,
  type StaticSitePublishOptions,
  type StaticSitePublishResult,
} from "./knowledge/exporter/output-plugins/target-plugins.js";
export {
  ChunkTypeSchema,
  DOMAIN_CHUNK_TYPES,
  KbDomainSchema,
  validateChunkTypesForDomain,
} from "./knowledge/types.js";
export type {
  ChunkRecord,
  ChunkSplitOutput,
  ChunkTier,
  ChunkType,
  ChunkingConfig,
  ChunkingStrategy,
  EmbeddingBatchRequest,
  EmbeddingBatchResult,
  EmbeddingStrategy,
  IngestDocumentInput,
  IngestResult,
  KbDomain,
  ParseStatus,
  ProcessConfig,
  RagEngineDriver,
  RetrievalHints,
  SplitDiagnostics,
  SyncResult,
  TierRejection,
} from "./knowledge/types.js";
export {
  parseCbmRows,
  parseTracePathOutput,
  queryCbmGraphEnrichment,
} from "./ingestion/code-intel/cbm-graph-client.js";
export { buildApiMindmap } from "./ingestion/code-intel/mindmap-builder.js";
export { fuseToApiSpecAndMarkdown } from "./ingestion/code-intel/openapi-fusion-engine.js";
export { runReadCodePipeline } from "./ingestion/code-intel/read-code-pipeline.js";
export {
  extractTsJsAst,
  tsTypeToJsonSchema,
} from "./ingestion/code-intel/ts-morph-extractor.js";
export type {
  AstExtractionResult,
  AstParameter,
  AstSymbol,
  AstTsDocInfo,
  CodeIntelEmitFormat,
  CodeIntelLang,
  GraphEnrichmentResult,
  GraphRouteBinding,
  MindmapArtifact,
  MindmapNode,
  ReadCodeRequest,
  ReadCodeResult,
} from "./ingestion/code-intel/types.js";
export {
  CORE_SUPPORTED_EXTENSIONS,
  ParserEngineRegistry,
  detectDocumentFormat,
} from "./ingestion/doc-parser/registry.js";
export {
  createDefaultParserRegistry,
  runParsePipeline,
} from "./ingestion/doc-parser/parse-pipeline.js";
export {
  buildApiSpecFromDocument,
  extractEndpointCandidates,
  extractMarkdownSections,
} from "./ingestion/doc-parser/markdown-structurer.js";
export { PaddleOcrSubprocessBackend } from "./ingestion/doc-parser/ocr/paddle-ocr-backend.js";
export { AnydocOfficeParserStrategy } from "./ingestion/doc-parser/parsers/anydoc-office-parser.js";
export { MarkItDownParserStrategy } from "./ingestion/doc-parser/parsers/markitdown-parser.js";
export { MediaMetadataParserStrategy } from "./ingestion/doc-parser/parsers/media-metadata-parser.js";
export { NativeConfigParserStrategy } from "./ingestion/doc-parser/parsers/native-config-parser.js";
export { NativeCsvBuiltinParserStrategy } from "./ingestion/doc-parser/parsers/native-csv-parser.js";
export { NativeMarkdownParserStrategy } from "./ingestion/doc-parser/parsers/native-markdown-parser.js";
export { NativeXmlParserStrategy } from "./ingestion/doc-parser/parsers/native-xml-parser.js";
export { PdfInspectorParserStrategy } from "./ingestion/doc-parser/parsers/pdf-inspector-parser.js";
export { StructuredConfigLogParserStrategy } from "./ingestion/doc-parser/parsers/structured-log-parser.js";
export {
  InputPluginManifestSchema,
  InputPluginRegistry,
  PLUGINS_ENABLED_DEFAULT,
  assertPluginsEnabled,
  type InputPluginManifest,
  type LoadedInputPlugin,
} from "./ingestion/doc-parser/plugins/plugin-loader.js";
export {
  ConnectorMetadataRegistry,
  ConnectorSyncRunner,
  LocalDirConnector,
  RssFeedConnector,
  WebUrlConnector,
  type Connector,
  type ConnectorAuthKind,
  type ConnectorCursor,
  type ConnectorFetchedItem,
  type ConnectorItemMeta,
  type ConnectorMetadata,
  type ConnectorSyncError,
  type ConnectorSyncReport,
  type StreamingConnector,
} from "./ingestion/doc-parser/plugins/connectors.js";
export { ZipRecursiveParserStrategy } from "./ingestion/doc-parser/parsers/zip-recursive-parser.js";
export {
  fetchRemotePage,
  isHttpUrl,
  isYoutubeUrl,
  saveSnapshot,
} from "./ingestion/doc-parser/snapshot.js";
export type {
  OcrBackend,
  OcrMode,
  OcrPageRequest,
  OcrPageResult,
  ParseEmitFormat,
  ParsePipelineRequest,
  ParsePipelineResult,
  ParseRequest,
  ParseSpan,
  ParseStage,
  ParserStrategy,
  ParserStrategyOutput,
} from "./ingestion/doc-parser/types.js";
export { createDefaultDispatcher, runCli } from "./cli/main.js";
export { canonicalStringify, computeContentHash } from "./ir/hash.js";
export {
  ProvenanceEnvelopeSchema,
  validateProvenanceEnvelope,
  type ProvenanceEnvelope,
} from "./ir/provenance.js";
export {
  DocumentClassificationSchema,
  DocumentFormatSchema,
  DocumentIRSchema,
  DocumentPageSchema,
  DocumentSectionSchema,
  ExtractedEndpointCandidateSchema,
  HttpMethodSchema,
  validateDocumentIR,
  type DocumentFormat,
  type DocumentIR,
  type DocumentPage,
  type DocumentSection,
} from "./ir/document-ir.js";
export {
  ApiSpecIRSchema,
  ApiSpecInfoSchema,
  ApiSpecOperationSchema,
  ApiSpecPathItemSchema,
  validateApiSpecIR,
  type ApiSpecIR,
  type ApiSpecOperation,
  type ApiSpecPathItem,
} from "./ir/api-spec-ir.js";
export {
  CallGraphEdgeSchema,
  CallGraphEdgeTypeSchema,
  CallGraphIRSchema,
  CallGraphNodeSchema,
  validateCallGraphIR,
  type CallGraphEdge,
  type CallGraphEdgeType,
  type CallGraphIR,
  type CallGraphNode,
} from "./ir/call-graph-ir.js";
export {
  exportCanonicalIrJsonSchemas,
  type CanonicalIrJsonSchemas,
} from "./ir/json-schema.js";
export {
  NoopExecutionHook,
  type ExecutionHook,
  type HookContext,
  type HookResult,
} from "./seams/execution-hooks.js";
export {
  DEFAULT_ENV_ALLOWLIST,
  SubprocessRunner,
  buildSanitizedEnv,
  type SubprocessOptions,
  type SubprocessResult,
} from "./runtime/subprocess-runner.js";
export {
  EmbedCreateRequestSchema,
  EmbedCreateResponseSchema,
  LlmCompleteRequestSchema,
  LlmCompleteResponseSchema,
  LlmMessageSchema,
  LlmUsageSchema,
  PricingSchema,
  ProviderConfigSchema,
  UsageRecordSchema,
  toRedactedProviderConfig,
  type EmbedCreateRequest,
  type EmbedCreateResponse,
  type LlmAdapter,
  type LlmCompleteRequest,
  type LlmCompleteResponse,
  type OptionalCompleteResult,
  type PricingConfig,
  type ProviderConfig,
  type ProviderConfigInput,
  type RedactedProviderConfig,
  type UsageBucket,
  type UsageMeterStore,
  type UsageQueryFilter,
  type UsageRecord,
  type UsageSummary,
} from "./llm/contract.js";
export {
  InMemoryUsageMeterStore,
  calculateEstimatedCost,
} from "./llm/usage-meter.js";
export { ByokLlmAdapter } from "./llm/byok-adapter.js";
export { NullLlmAdapter } from "./llm/null-adapter.js";
export { LlmAdapterFacade } from "./llm/adapter-facade.js";
export { kbQueryCommand, registerKbQueryCommand } from "./cli/commands/kb-query-cmd.js";
export * from "./knowledge/retrieval/index.js";
export type {
  SearchRequest,
  SearchCandidate,
  SearchCandidatesResult,
} from "./knowledge/types.js";
export { kbRecallTestCommand, registerKbRecallTestCommand } from "./cli/commands/kb-recall-test-cmd.js";
export * from "./knowledge/eval/index.js";
export { extractPythonAst } from "./ingestion/code-intel/python-ast-extractor.js";
export { extractGoAst } from "./ingestion/code-intel/go-ast-extractor.js";
export { previewCommand, registerPreviewCommand } from "./cli/commands/preview-cmd.js";
export { genMockCommand, registerGenMockCommand } from "./cli/commands/gen-mock-cmd.js";
export { genEvalCommand, registerGenEvalCommand } from "./cli/commands/gen-eval-cmd.js";
export * from "./verification/index.js";
export { createMcpCommand, registerMcpCommand } from "./cli/commands/mcp-cmd.js";
export {
  CORE_CLI_TOOL_BY_MCP_NAME,
  CORE_CLI_TOOL_CATALOG,
} from "./core/cli-tool-catalog.js";
export {
  VALID_CHUNKER_KINDS,
  VALID_EMBEDDING_ENGINES,
  resolveChunkingStrategy,
  resolveEmbeddingStrategy,
  type ChunkerKind,
  type EmbeddingEngineKind,
} from "./knowledge/strategy-factory.js";
export * from "./mcp/index.js";
