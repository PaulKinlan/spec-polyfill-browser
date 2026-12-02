export interface SpecAssertionMeta {
  id: string;
  label: string;
}

export interface SpecProposalMeta {
  id: "navigator-modelcontext" | "web-island-element" | "declarative-egress-guard";
  title: string;
  shortLabel: string;
  surface: string;
  specUrl: string;
  essays: string[];
  statusSummary: string;
  polyfillStrategy: string;
  assertions: SpecAssertionMeta[];
}

export declare const SPEC_PROPOSALS: readonly SpecProposalMeta[];

export declare class SchemaValidationError extends Error {
  code: string;
  errors: string[];
  constructor(message: string, errors?: string[]);
}

export interface JsonSchemaValidationResult {
  valid: boolean;
  errors: string[];
}

export declare function validateJsonSchema(
  value: unknown,
  schema: Record<string, unknown> | undefined,
  path?: string
): JsonSchemaValidationResult;

export interface ModelContextToolDefinition<TInput = Record<string, unknown>, TOutput = unknown> {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  execute: (input: TInput, context: { toolName: string }) => Promise<TOutput> | TOutput;
}

export interface ModelContextLike {
  isPolyfill?: boolean;
  registerTool: (definition: ModelContextToolDefinition, options?: { signal?: AbortSignal }) => {
    registered: boolean;
    aborted: boolean;
    name: string;
  };
  unregisterTool: (name: string) => boolean;
  provideContext: (context?: { tools?: ModelContextToolDefinition[] }) => {
    count: number;
    tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
  };
  clearContext: () => { cleared: number };
  listTools: () => Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
  hasTool: (name: string) => boolean;
  executeTool: (
    name: string,
    input?: Record<string, unknown>
  ) => Promise<{ toolName: string; output: unknown; durationMs: number }>;
  callTool: (
    name: string,
    input?: Record<string, unknown>
  ) => Promise<{ toolName: string; output: unknown; durationMs: number }>;
}

export declare function createModelContextPolyfill(config?: { performance?: Performance }): ModelContextLike;

export declare function installModelContextPolyfill(
  targetNavigator: Record<string, unknown> | unknown,
  config?: { performance?: Performance }
): { mode: "native" | "polyfill"; installed: boolean; api: ModelContextLike };

export interface ParsedCapabilityAllowlist {
  raw: string;
  tokens: string[];
  invalidTokens: string[];
  valid: boolean;
  uiCapabilities: string[];
  toolCapabilities: string[];
  allows: (requested: string) => boolean;
}

export declare function parseCapabilityAllowlist(rawAttr?: string | null): ParsedCapabilityAllowlist;

export interface FrameContractEnvelope {
  type: "web-island:contract";
  version: 1;
  islandId: string;
  origin: string;
  sandboxPolicy: string;
  capabilities: string[];
  validCapabilities: boolean;
  formValue: string | null;
  ariaState: {
    role: string;
    ariaLabel: string;
    states: string[];
  };
  issuedAt: string;
}

export declare function serializeFrameContract(state: Record<string, unknown>): FrameContractEnvelope;

export declare function verifyFrameContractMessage(
  envelope: unknown,
  expectedOrigin: string,
  expectedIslandId?: string
): { valid: boolean; reason: string; contract: FrameContractEnvelope | null };

export declare function defineWebIslandElement(env?: Record<string, unknown>): {
  mode: string;
  tagName: string;
  defined: boolean;
  ElementClass?: unknown;
  createInstance?: (attrs?: Record<string, string>) => unknown;
};

export declare function createHeadlessWebIsland(options?: {
  islandId?: string;
  capabilities?: string;
  sandboxPolicy?: string;
  origin?: string;
}): Record<string, unknown>;

export interface ParsedConnectionAllowlist {
  valid: boolean;
  failClosed: boolean;
  mode: "deny-all" | "allowlist";
  patterns: Array<{ kind: string; raw: string; pattern: string }>;
  reportTo: string | null;
  raw: string;
  reason: string;
}

export declare function parseConnectionAllowlistHeader(
  headerValue: string | null | undefined,
  responseOrigin?: string
): ParsedConnectionAllowlist;

export interface ParsedCspConnectSrc {
  active: boolean;
  directive: string | null;
  mode: "unrestricted" | "deny-all" | "wildcard" | "allowlist";
  sources: string[];
}

export declare function parseCspConnectSrc(
  cspHeader: string | null | undefined,
  selfOrigin?: string
): ParsedCspConnectSrc;

export declare function evaluateEgressRequest(
  allowlistPolicy: ParsedConnectionAllowlist,
  targetUrlString: string,
  cspPolicy?: ParsedCspConnectSrc
): { allowed: boolean; blockedBy: string | null; matchedPattern: string | null; reason: string };

export declare function createEgressGuard(options: {
  headerValue: string;
  cspHeader?: string;
  responseOrigin?: string;
  enforce?: boolean;
  fetchImpl?: typeof fetch;
  onViolation?: (report: Record<string, unknown>) => void;
}): {
  policy: ParsedConnectionAllowlist;
  cspPolicy: ParsedCspConnectSrc;
  violations: Array<Record<string, unknown>>;
  evaluate: (inputUrl: string) => { allowed: boolean; blockedBy: string | null; matchedPattern: string | null; reason: string };
  guardedFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<unknown>;
};

export interface ConformanceAssertionResult {
  id: string;
  label: string;
  expected: string;
  actual: string;
  passed: boolean;
  mode: string;
  durationMs: number;
  detail: string;
}

export interface ConformanceSuiteResult {
  id: string;
  title: string;
  shortLabel: string;
  specUrl: string;
  essays: string[];
  nativeSupport: "native" | "partial" | "absent";
  polyfillActive: boolean;
  executionMode: string;
  durationMs: number;
  measureName: string;
  measureDurationMs: number | null;
  passedCount: number;
  nativePassedCount: number;
  polyfillPassedCount: number;
  totalCount: number;
  assertions: ConformanceAssertionResult[];
}

export interface ConformanceRunSummary {
  suites: ConformanceSuiteResult[];
  totalAssertions: number;
  passedAssertions: number;
  nativePassedAssertions: number;
  polyfillPassedAssertions: number;
  failedAssertions: number;
  overheadMs: number;
  marks: Array<{ entryType: string; name: string; startTime: number; duration: number }>;
  measures: Array<{ entryType: string; name: string; startTime: number; duration: number }>;
  timestamp: string;
}

export declare function runSpecConformanceSuite(runtimeEnv?: Record<string, unknown>): Promise<ConformanceRunSummary>;
