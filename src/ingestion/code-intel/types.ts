import type { EmitStageFn } from "../../core/envelope.js";
import type { ApiSpecIR } from "../../ir/api-spec-ir.js";
import type { CallGraphIR } from "../../ir/call-graph-ir.js";

export type CodeIntelLang = "ts" | "js" | "python" | "go" | "auto" | "other";
export type CodeIntelEmitFormat = "openapi" | "md" | "all";
export type CodeIntelDegraded = "no_call_graph" | "ast_fallback_graph" | null;

export interface AstParameter {
  readonly name: string;
  readonly optional: boolean;
  readonly typeText: string;
  readonly schema: Record<string, unknown>;
  readonly description?: string;
}

export interface AstTsDocInfo {
  readonly summary?: string;
  readonly description?: string;
  readonly params?: Readonly<Record<string, string>>;
  readonly returns?: string;
  readonly examples?: readonly string[];
  readonly deprecated?: boolean | string;
}

export interface AstSymbol {
  readonly id: string;
  readonly name: string;
  readonly qualifiedName: string;
  readonly kind: "function" | "method" | "interface" | "type" | "enum" | "class";
  readonly filePath: string;
  readonly relativeFile: string;
  readonly line: number;
  readonly fromDts: boolean;
  readonly signature: string;
  readonly parameters: readonly AstParameter[];
  readonly returnTypeText: string;
  readonly returnSchema: Record<string, unknown>;
  readonly tsdoc: AstTsDocInfo;
  readonly typeParameters?: readonly string[];
  readonly properties?: Readonly<Record<string, Record<string, unknown>>>;
  readonly requiredProperties?: readonly string[];
  readonly enumValues?: readonly (string | number)[];
}

export interface GraphRouteBinding {
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS" | "TRACE";
  readonly path: string;
  readonly handlerName?: string;
  readonly handlerQualifiedName?: string;
  readonly filePath?: string;
  readonly line?: number;
  readonly callers?: readonly string[];
  readonly callees?: readonly string[];
}

export interface AstExtractionResult {
  readonly entryPath: string;
  readonly rootDir: string;
  readonly lang: CodeIntelLang;
  readonly filesScanned: readonly string[];
  readonly symbols: readonly AstSymbol[];
  readonly staticRoutes: readonly GraphRouteBinding[];
}

export interface GraphEnrichmentResult {
  readonly callGraph?: CallGraphIR;
  readonly routeBindings: readonly GraphRouteBinding[];
  readonly implementsRelations: ReadonlyArray<{
    readonly interfaceName: string;
    readonly implementationName: string;
  }>;
  readonly degraded: CodeIntelDegraded;
  readonly degradedReason?: string;
}

export interface MindmapNode {
  readonly id: string;
  readonly label: string;
  readonly kind: "root" | "tag" | "endpoint" | "schema" | "caller" | "callee";
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly children?: readonly MindmapNode[];
}

export interface MindmapArtifact {
  readonly title: string;
  readonly generatedAt: string;
  readonly root: MindmapNode;
}

export interface CodeDriftSummary {
  readonly total: number;
  readonly docOnly: number;
  readonly codeOnly: number;
  readonly fused: number;
  readonly unknown: number;
  readonly withDrift: number;
}

export interface ReadCodeRequest {
  readonly entryPath: string;
  readonly workdir: string;
  readonly lang: CodeIntelLang;
  readonly emit: CodeIntelEmitFormat;
  readonly withCallGraph: boolean;
  readonly withMindmap: boolean;
  readonly docSpecPath?: string;
  readonly outFile?: string;
  readonly outDir?: string;
  readonly cbmCommand?: string;
  readonly cbmArgs?: readonly string[];
  readonly onStage?: EmitStageFn;
}

export interface ReadCodeResult {
  readonly entryPath: string;
  readonly lang: CodeIntelLang;
  readonly emit: CodeIntelEmitFormat;
  readonly degraded: CodeIntelDegraded;
  readonly degradedReason?: string;
  readonly fused?: boolean;
  readonly driftSummary?: CodeDriftSummary;
  readonly apiSpec: ApiSpecIR;
  readonly markdown: string;
  readonly callGraph?: CallGraphIR;
  readonly mindmap?: MindmapArtifact;
  readonly astSummary: {
    readonly filesScanned: number;
    readonly symbolCount: number;
    readonly routeCount: number;
  };
  readonly writtenFiles: readonly string[];
}
