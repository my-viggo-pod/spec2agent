// ApiForge Control Plane 公共模块导出入口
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
