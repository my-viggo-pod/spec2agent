// ApiForge Control Plane 公共模块导出入口
export {
  ExitCodeRegistry,
  WireError,
  type ErrorCode,
  type ErrorEnvelope,
  type ExitCodeEntry,
  type ExitRisk,
  type RetryableState,
  type WireErrorOptions,
} from "./cli/exit-codes.js";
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
} from "./cli/envelope.js";
export {
  CommandDispatcher,
  assertWithinWorkdir,
  parseGlobalFlags,
  type CommandContext,
  type CommandDefinition,
  type CommandHandlerResult,
  type DispatchOutcome,
  type DispatcherOptions,
  type ParsedGlobalFlags,
} from "./dispatcher/command-dispatcher.js";
export {
  exitCodesCommand,
  registerExitCodesCommand,
} from "./cli/commands/exit-codes-cmd.js";
export { createDefaultDispatcher, runCli } from "./cli/main.js";
export { canonicalStringify, computeContentHash } from "./ir/hash.js";
export {
  ProvenanceEnvelopeSchema,
  validateProvenanceEnvelope,
  validateSchema,
  type ProvenanceEnvelope,
} from "./ir/provenance.js";
export {
  DocumentClassificationSchema,
  DocumentFormatSchema,
  DocumentIRSchema,
  DocumentPageSchema,
  DocumentSectionSchema,
  ExtractedEndpointCandidateSchema,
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
  validateApiSpecIR,
  type ApiSpecIR,
  type ApiSpecOperation,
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
  parseBridgeInput,
  type EmbedCreateRequest,
  type EmbedCreateResponse,
  type LlmAdapter,
  type LlmCompleteRequest,
  type LlmCompleteResponse,
  type OptionalCompleteResult,
  type PricingConfig,
  type ProviderConfig,
  type ProviderConfigInput,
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
