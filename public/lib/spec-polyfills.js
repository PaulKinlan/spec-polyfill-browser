// Pure conformance test runner and polyfill contracts for emerging Web + AI standards.
// Runs identically in Cloudflare Workers (metadata/validation), Node 25 tests, and browsers.

export const SPEC_PROPOSALS = Object.freeze([
  {
    id: "navigator-modelcontext",
    title: "navigator.modelContext (WebMCP)",
    shortLabel: "WebMCP",
    surface: "navigator.modelContext",
    specUrl: "https://webmachinelearning.github.io/webmcp/",
    essays: ["https://aifoc.us/webmcp-is-the-new-web-intents/"],
    statusSummary:
      "Emerging W3C Web Machine Learning Community Group API for registering page-scoped tools with typed JSON Schemas. Absent in standard browser builds unless behind experimental flags.",
    polyfillStrategy:
      "Installs a deterministic ModelContextRegistry on navigator.modelContext supporting registerTool(def, { signal }), unregisterTool(name), provideContext({ tools }), clearContext(), listTools(), and JSON-Schema-validated executeTool(name, input).",
    assertions: [
      { id: "mc-surface-detect", label: "Detect native navigator.modelContext vs polyfill installation" },
      { id: "mc-register-and-list", label: "registerTool() registers metadata and inputSchema into listTools()" },
      { id: "mc-schema-valid-exec", label: "executeTool() invokes tool handler with schema-valid arguments" },
      { id: "mc-schema-invalid-reject", label: "executeTool() rejects invalid arguments before invoking execute()" },
      { id: "mc-lifecycle-abort-and-provide", label: "AbortSignal unregistration, provideContext(), and clearContext() isolate state" }
    ]
  },
  {
    id: "web-island-element",
    title: "<web-island> Custom Element + ElementInternals",
    shortLabel: "<web-island>",
    surface: "customElements.define('web-island', ...)",
    specUrl: "https://html.spec.whatwg.org/multipage/custom-elements.html#the-elementinternals-interface",
    essays: [
      "https://aifoc.us/embedding/",
      "https://aifoc.us/the-browser-is-the-sandbox/"
    ],
    statusSummary:
      "Uses Baseline Custom Elements v1 and ElementInternals (formAssociated, ARIA states, CustomStateSet) to formalize capability-scoped embedded islands and cross-frame postMessage contracts.",
    polyfillStrategy:
      "Defines <web-island> over HTMLElement + attachInternals() (with headless fallback in non-DOM runtimes), parses capabilities=\"theme resize tool:search\", validates capability tokens, binds form value/validity, and verifies cross-frame contract origin envelopes.",
    assertions: [
      { id: "wi-registry-define", label: "Define <web-island> via CustomElementRegistry (or headless test registry)" },
      { id: "wi-element-internals", label: "Attach ElementInternals with ARIA region role, label, and validity state" },
      { id: "wi-capability-parse", label: "Parse capabilities allowlist and deny undeclared tool capabilities" },
      { id: "wi-form-participation", label: "Serialize capability contract into form participation state" },
      { id: "wi-frame-contract-serialize", label: "Serialize and origin-verify cross-frame postMessage contract envelope" }
    ]
  },
  {
    id: "declarative-egress-guard",
    title: "Declarative Egress Guard (Connection-Allowlist & CSP)",
    shortLabel: "Egress Guard",
    surface: "Connection-Allowlist / ReportingObserver",
    specUrl: "https://wicg.github.io/connection-allowlists",
    essays: ["https://aifoc.us/the-browser-is-the-sandbox/"],
    statusSummary:
      "Connection-Allowlist is a WICG proposal enforcing deny-by-default outbound connection lists via HTTP headers. CSP connect-src and ReportingObserver are widely supported, while Connection-Allowlist: () enforcement depends on engine support.",
    polyfillStrategy:
      "Parses RFC 9651 Structured Field Inner Lists (including fail-closed empty list () and response-origin), intersects with CSP connect-src directives, wraps fetch in enforced or report-only mode, and reads live /probe/connection-allowlist ReportingObserver telemetry.",
    assertions: [
      { id: "egress-empty-fail-closed", label: "Connection-Allowlist: () parses as deny-all and blocks outbound URLs" },
      { id: "egress-malformed-fail-closed", label: "Malformed Connection-Allowlist header fails closed rather than failing open" },
      { id: "egress-response-origin-match", label: "response-origin token and URLPattern strings match exact origins and block unlisted hosts" },
      { id: "egress-csp-connect-src", label: "Intersection with CSP connect-src restricts outbound connections to allowed set" },
      { id: "egress-guarded-fetch-block", label: "guardedFetch() rejects disallowed egress and emits structured violation report" }
    ]
  }
]);

const TOOL_NAME_RE = /^[a-zA-Z0-9_.:-]+$/;
const CAPABILITY_TOKEN_RE = /^[a-z][a-z0-9-]*(:[a-z0-9_.*-]+)?$/;
const SF_TOKEN_RE = /^[a-zA-Z*][a-zA-Z0-9!#$%&'*+.^_`|~:/-]*$/;

export class SchemaValidationError extends Error {
  /**
   * @param {string} message
   * @param {string[]} errors
   */
  constructor(message, errors = []) {
    super(message);
    this.name = "SchemaValidationError";
    this.code = "INVALID_TOOL_INPUT";
    this.errors = errors;
  }
}

/**
 * Safe timing helper returning monotonic milliseconds when available.
 * @param {{ now?: () => number } | undefined} perf
 * @returns {number}
 */
function nowMs(perf) {
  if (perf && typeof perf.now === "function") {
    return perf.now();
  }
  if (typeof globalThis.performance?.now === "function") {
    return globalThis.performance.now();
  }
  return Date.now();
}

/**
 * Safely record a performance mark without throwing if mark API is absent.
 * @param {any} perf
 * @param {string} name
 */
function safeMark(perf, name) {
  try {
    if (perf && typeof perf.mark === "function") {
      perf.mark(name);
    }
  } catch {
    // Ignore unsupported mark options in minimal test shims.
  }
}

/**
 * Safely record a performance measure and return duration in ms when possible.
 * @param {any} perf
 * @param {string} name
 * @param {string} startMark
 * @param {string} endMark
 * @returns {number | null}
 */
function safeMeasure(perf, name, startMark, endMark) {
  try {
    if (perf && typeof perf.measure === "function") {
      const entry = perf.measure(name, startMark, endMark);
      if (entry && typeof entry.duration === "number") {
        return entry.duration;
      }
      if (typeof perf.getEntriesByName === "function") {
        const entries = perf.getEntriesByName(name, "measure");
        if (entries.length > 0) {
          return entries[entries.length - 1].duration;
        }
      }
    }
  } catch {
    // Ignore if marks are missing in minimal performance stubs.
  }
  return null;
}

/**
 * Validates a value against a subset of JSON Schema Draft 2020-12 used by WebMCP tools.
 * @param {unknown} value
 * @param {Record<string, any> | undefined} schema
 * @param {string} path
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateJsonSchema(value, schema, path = "$") {
  const errors = [];
  if (!schema || typeof schema !== "object") {
    return { valid: true, errors };
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${path}: value must be one of ${JSON.stringify(schema.enum)}`);
  }

  if (schema.type) {
    const typeOk = checkJsonType(value, schema.type);
    if (!typeOk) {
      errors.push(`${path}: expected type "${schema.type}", received ${describeType(value)}`);
      return { valid: false, errors };
    }
  }

  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      errors.push(`${path}: string length ${value.length} is less than minLength ${schema.minLength}`);
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      errors.push(`${path}: string length ${value.length} exceeds maxLength ${schema.maxLength}`);
    }
    if (typeof schema.pattern === "string") {
      const re = new RegExp(schema.pattern);
      if (!re.test(value)) {
        errors.push(`${path}: string does not match pattern ${schema.pattern}`);
      }
    }
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      errors.push(`${path}: number ${value} is less than minimum ${schema.minimum}`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      errors.push(`${path}: number ${value} exceeds maximum ${schema.maximum}`);
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push(`${path}: array length ${value.length} is less than minItems ${schema.minItems}`);
    }
    if (schema.items && typeof schema.items === "object") {
      for (let i = 0; i < value.length; i += 1) {
        const nested = validateJsonSchema(value[i], schema.items, `${path}[${i}]`);
        errors.push(...nested.errors);
      }
    }
  }

  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const obj = /** @type {Record<string, unknown>} */ (value);
    const props = schema.properties && typeof schema.properties === "object" ? schema.properties : {};

    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(obj, reqKey) || obj[reqKey] === undefined) {
          errors.push(`${path}.${reqKey}: required property is missing`);
        }
      }
    }

    for (const [key, propSchema] of Object.entries(props)) {
      if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined) {
        const nested = validateJsonSchema(obj[key], propSchema, `${path}.${key}`);
        errors.push(...nested.errors);
      }
    }

    if (schema.additionalProperties === false) {
      for (const key of Object.keys(obj)) {
        if (!Object.prototype.hasOwnProperty.call(props, key)) {
          errors.push(`${path}.${key}: unexpected additional property`);
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

function describeType(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function checkJsonType(value, expectedType) {
  switch (expectedType) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value);
    case "null":
      return value === null;
    default:
      return true;
  }
}

/**
 * Validates a WebMCP tool definition before registration.
 * @param {any} definition
 */
function assertValidToolDefinition(definition) {
  if (!definition || typeof definition !== "object") {
    throw new TypeError("Tool definition must be an object.");
  }
  if (typeof definition.name !== "string" || !TOOL_NAME_RE.test(definition.name)) {
    throw new TypeError(`Invalid tool name "${String(definition.name)}".`);
  }
  if (typeof definition.description !== "string" || definition.description.trim().length === 0) {
    throw new TypeError(`Tool "${definition.name}" requires a non-empty description.`);
  }
  if (typeof definition.execute !== "function") {
    throw new TypeError(`Tool "${definition.name}" requires an execute function.`);
  }
  if (definition.inputSchema !== undefined) {
    if (typeof definition.inputSchema !== "object" || definition.inputSchema === null) {
      throw new TypeError(`Tool "${definition.name}" inputSchema must be an object.`);
    }
    if (definition.inputSchema.type && definition.inputSchema.type !== "object") {
      throw new TypeError(`Tool "${definition.name}" root inputSchema.type must be "object".`);
    }
  }
}

/**
 * Creates a deterministic WebMCP `navigator.modelContext` polyfill registry.
 * Supports both current `registerTool(def, { signal })` and earlier draft
 * `provideContext({ tools })` / `clearContext()` methods.
 * @param {{ performance?: any }} [config]
 */
export function createModelContextPolyfill(config = {}) {
  const perf = config.performance || globalThis.performance;
  /** @type {Map<string, { definition: any, cleanupSignal: (() => void) | null }>} */
  const registry = new Map();

  function unregisterTool(name) {
    const entry = registry.get(name);
    if (!entry) return false;
    if (entry.cleanupSignal) {
      entry.cleanupSignal();
    }
    registry.delete(name);
    safeMark(perf, `webmcp:unregister:${name}`);
    return true;
  }

  function registerTool(definition, options = {}) {
    assertValidToolDefinition(definition);
    const signal = options?.signal;
    if (signal && signal.aborted) {
      return { registered: false, aborted: true, name: definition.name };
    }
    if (registry.has(definition.name)) {
      throw new Error(`Tool "${definition.name}" is already registered.`);
    }

    let cleanupSignal = null;
    if (signal && typeof signal.addEventListener === "function") {
      const onAbort = () => {
        unregisterTool(definition.name);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      cleanupSignal = () => {
        if (typeof signal.removeEventListener === "function") {
          signal.removeEventListener("abort", onAbort);
        }
      };
    }

    const normalized = {
      name: definition.name,
      description: definition.description.trim(),
      inputSchema: definition.inputSchema ? structuredCloneSafe(definition.inputSchema) : { type: "object", properties: {} },
      annotations: definition.annotations ? structuredCloneSafe(definition.annotations) : undefined,
      execute: definition.execute
    };

    registry.set(definition.name, { definition: normalized, cleanupSignal });
    safeMark(perf, `webmcp:register:${definition.name}`);
    return { registered: true, aborted: false, name: definition.name };
  }

  function clearContext() {
    const count = registry.size;
    for (const name of Array.from(registry.keys())) {
      unregisterTool(name);
    }
    safeMark(perf, "webmcp:clearContext");
    return { cleared: count };
  }

  function provideContext(context = {}) {
    const tools = Array.isArray(context?.tools) ? context.tools : [];
    const seen = new Set();
    for (const tool of tools) {
      assertValidToolDefinition(tool);
      if (seen.has(tool.name)) {
        throw new Error(`Duplicate tool "${tool.name}" in provideContext() batch.`);
      }
      seen.add(tool.name);
    }
    clearContext();
    for (const tool of tools) {
      registerTool(tool);
    }
    safeMark(perf, "webmcp:provideContext");
    return { count: registry.size, tools: listTools() };
  }

  function listTools() {
    return Array.from(registry.values()).map(({ definition }) => ({
      name: definition.name,
      description: definition.description,
      inputSchema: structuredCloneSafe(definition.inputSchema),
      ...(definition.annotations ? { annotations: structuredCloneSafe(definition.annotations) } : {})
    }));
  }

  function hasTool(name) {
    return registry.has(name);
  }

  async function executeTool(name, input = {}) {
    const entry = registry.get(name);
    if (!entry) {
      throw new Error(`Unknown modelContext tool "${name}".`);
    }
    const validation = validateJsonSchema(input, entry.definition.inputSchema, "$");
    if (!validation.valid) {
      throw new SchemaValidationError(
        `Invalid arguments for tool "${name}": ${validation.errors.join("; ")}`,
        validation.errors
      );
    }

    const startMark = `webmcp:exec:start:${name}`;
    const endMark = `webmcp:exec:end:${name}`;
    const measureName = `webmcp:exec:${name}`;
    const t0 = nowMs(perf);
    safeMark(perf, startMark);
    const output = await entry.definition.execute(structuredCloneSafe(input), { toolName: name });
    safeMark(perf, endMark);
    const measured = safeMeasure(perf, measureName, startMark, endMark);
    const durationMs = measured !== null ? measured : Math.max(0, nowMs(perf) - t0);

    return {
      toolName: name,
      output,
      durationMs
    };
  }

  return {
    isPolyfill: true,
    registerTool,
    unregisterTool,
    provideContext,
    clearContext,
    listTools,
    hasTool,
    executeTool,
    callTool: executeTool
  };
}

/**
 * Installs the WebMCP polyfill on a navigator-like object if native `modelContext`
 * is missing or incomplete.
 * @param {any} targetNavigator
 * @param {{ performance?: any }} [config]
 */
export function installModelContextPolyfill(targetNavigator, config = {}) {
  const existing = targetNavigator?.modelContext;
  if (existing && typeof existing.registerTool === "function") {
    return {
      mode: "native",
      installed: false,
      api: existing
    };
  }
  const polyfill = createModelContextPolyfill(config);
  if (targetNavigator && typeof targetNavigator === "object") {
    try {
      Object.defineProperty(targetNavigator, "modelContext", {
        value: polyfill,
        configurable: true,
        enumerable: true,
        writable: true
      });
    } catch {
      targetNavigator.modelContext = polyfill;
    }
  }
  return {
    mode: "polyfill",
    installed: true,
    api: polyfill
  };
}

/**
 * Parses `<web-island capabilities="...">` allowlist tokens and enforces fail-closed matching.
 * @param {string | null | undefined} rawAttr
 */
export function parseCapabilityAllowlist(rawAttr = "") {
  const raw = typeof rawAttr === "string" ? rawAttr.trim() : "";
  const rawTokens = raw.length === 0 ? [] : raw.split(/\s+/);
  /** @type {string[]} */
  const tokens = [];
  /** @type {string[]} */
  const invalidTokens = [];
  const seen = new Set();

  for (const token of rawTokens) {
    const normalized = token.toLowerCase();
    if (!CAPABILITY_TOKEN_RE.test(normalized)) {
      invalidTokens.push(token);
      continue;
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      tokens.push(normalized);
    }
  }

  const toolCapabilities = tokens.filter((t) => t.startsWith("tool:"));
  const uiCapabilities = tokens.filter((t) => !t.startsWith("tool:"));

  /**
   * @param {string} requested
   * @returns {boolean}
   */
  function allows(requested) {
    if (invalidTokens.length > 0 || tokens.length === 0 || typeof requested !== "string") {
      return false;
    }
    const norm = requested.trim().toLowerCase();
    if (seen.has(norm)) return true;
    const colonIdx = norm.indexOf(":");
    if (colonIdx > 0) {
      const prefixWildcard = `${norm.slice(0, colonIdx)}:*`;
      if (seen.has(prefixWildcard)) return true;
    }
    return false;
  }

  return {
    raw,
    tokens,
    invalidTokens,
    valid: invalidTokens.length === 0,
    uiCapabilities,
    toolCapabilities,
    allows
  };
}

/**
 * Headless/fallback ElementInternals implementation matching formAssociated + ARIA surface.
 * @param {any} host
 */
export function createElementInternalsShim(host) {
  let formValue = null;
  let validity = {
    valueMissing: false,
    typeMismatch: false,
    patternMismatch: false,
    tooLong: false,
    tooShort: false,
    rangeUnderflow: false,
    rangeOverflow: false,
    stepMismatch: false,
    badInput: false,
    customError: false,
    valid: true
  };
  let validationMessage = "";
  const states = new Set();

  return {
    isShim: true,
    shadowRoot: host?.shadowRoot ?? null,
    form: host?.form ?? null,
    role: null,
    ariaLabel: null,
    ariaLive: null,
    states,
    setFormValue(value) {
      formValue = value === undefined ? null : String(value);
    },
    getFormValue() {
      return formValue;
    },
    setValidity(flags = {}, message = "") {
      const next = {
        valueMissing: Boolean(flags.valueMissing),
        typeMismatch: Boolean(flags.typeMismatch),
        patternMismatch: Boolean(flags.patternMismatch),
        tooLong: Boolean(flags.tooLong),
        tooShort: Boolean(flags.tooShort),
        rangeUnderflow: Boolean(flags.rangeUnderflow),
        rangeOverflow: Boolean(flags.rangeOverflow),
        stepMismatch: Boolean(flags.stepMismatch),
        badInput: Boolean(flags.badInput),
        customError: Boolean(flags.customError),
        valid: true
      };
      const hasError = Object.entries(next).some(([k, v]) => k !== "valid" && v === true);
      next.valid = !hasError;
      validity = next;
      validationMessage = hasError ? String(message || "Invalid element state") : "";
    },
    get validity() {
      return validity;
    },
    get validationMessage() {
      return validationMessage;
    },
    checkValidity() {
      return validity.valid;
    },
    reportValidity() {
      return validity.valid;
    }
  };
}

/**
 * Serializes a `<web-island>` capability and ARIA contract for cross-frame `postMessage`.
 * @param {Record<string, any>} state
 */
export function serializeFrameContract(state) {
  const parsed = parseCapabilityAllowlist(state.capabilitiesRaw ?? (Array.isArray(state.capabilities) ? state.capabilities.join(" ") : ""));
  return {
    type: "web-island:contract",
    version: 1,
    islandId: String(state.islandId || "island-default"),
    origin: String(state.origin || "null"),
    sandboxPolicy: String(state.sandboxPolicy || "allow-scripts"),
    capabilities: parsed.tokens,
    validCapabilities: parsed.valid,
    formValue: state.formValue ?? null,
    ariaState: {
      role: state.ariaState?.role || "region",
      ariaLabel: state.ariaState?.ariaLabel || "Web Island",
      states: Array.isArray(state.ariaState?.states) ? [...state.ariaState.states] : []
    },
    issuedAt: new Date().toISOString()
  };
}

/**
 * Verifies an incoming `postMessage` contract envelope against origin and expected schema.
 * @param {unknown} envelope
 * @param {string} expectedOrigin
 * @param {string} [expectedIslandId]
 */
export function verifyFrameContractMessage(envelope, expectedOrigin, expectedIslandId) {
  if (!envelope || typeof envelope !== "object") {
    return { valid: false, reason: "Envelope must be an object", contract: null };
  }
  const msg = /** @type {Record<string, any>} */ (envelope);
  if (msg.type !== "web-island:contract" || msg.version !== 1) {
    return { valid: false, reason: "Unexpected message type or version", contract: null };
  }
  if (typeof msg.origin !== "string" || msg.origin !== expectedOrigin) {
    return { valid: false, reason: `Untrusted origin "${String(msg.origin)}" (expected "${expectedOrigin}")`, contract: null };
  }
  if (expectedIslandId && msg.islandId !== expectedIslandId) {
    return { valid: false, reason: `Mismatched islandId "${String(msg.islandId)}"`, contract: null };
  }
  if (!Array.isArray(msg.capabilities)) {
    return { valid: false, reason: "Capabilities must be an array", contract: null };
  }
  return { valid: true, reason: "Verified", contract: msg };
}

/**
 * Defines `<web-island>` Custom Element v1 in browser DOM environments or returns
 * a headless test harness constructor in non-DOM environments.
 * @param {any} [env]
 */
export function defineWebIslandElement(env = globalThis) {
  const hasDom = Boolean(env?.HTMLElement && env?.customElements && env?.document);
  if (!hasDom) {
    return {
      mode: "headless-shim",
      tagName: "web-island",
      defined: false,
      createInstance: (attrs = {}) => createHeadlessWebIsland(attrs)
    };
  }

  const existing = env.customElements.get("web-island");
  if (existing) {
    return {
      mode: "native-dom",
      tagName: "web-island",
      defined: true,
      ElementClass: existing
    };
  }

  class WebIslandElement extends env.HTMLElement {
    static formAssociated = true;
    static observedAttributes = ["capabilities", "island-id", "src", "sandbox-policy", "name"];

    constructor() {
      super();
      this._shadow = this.shadowRoot || this.attachShadow({ mode: "open" });
      this._hasNativeInternals = typeof this.attachInternals === "function";
      this._internals = this._hasNativeInternals ? this.attachInternals() : createElementInternalsShim(this);
      this._lastFormValue = null;
      this._renderShadow();
      this._syncInternals();
    }

    connectedCallback() {
      this._renderShadow();
      this._syncInternals();
    }

    attributeChangedCallback() {
      this._renderShadow();
      this._syncInternals();
    }

    getCapabilities() {
      return parseCapabilityAllowlist(this.getAttribute("capabilities") || "");
    }

    allows(capability) {
      return this.getCapabilities().allows(capability);
    }

    toFrameContract(targetOrigin) {
      const parsed = this.getCapabilities();
      const states = this._getStateList();
      return serializeFrameContract({
        islandId: this.getAttribute("island-id") || this.id || "web-island-1",
        origin: targetOrigin || env.location?.origin || "null",
        sandboxPolicy: this.getAttribute("sandbox-policy") || "allow-scripts",
        capabilitiesRaw: parsed.raw,
        formValue: this._lastFormValue,
        ariaState: {
          role: this._internals.role || "region",
          ariaLabel: this._internals.ariaLabel || "Web Island Container",
          states
        }
      });
    }

    getInternalsSnapshot() {
      const parsed = this.getCapabilities();
      return {
        hasNativeInternals: this._hasNativeInternals,
        formAssociated: WebIslandElement.formAssociated,
        role: this._internals.role ?? null,
        ariaLabel: this._internals.ariaLabel ?? null,
        validityValid: Boolean(this._internals.validity?.valid),
        validationMessage: this._internals.validationMessage || "",
        formValue: this._lastFormValue,
        capabilities: parsed.tokens,
        invalidCapabilities: parsed.invalidTokens,
        states: this._getStateList()
      };
    }

    _getStateList() {
      if (this._internals?.states && typeof this._internals.states[Symbol.iterator] === "function") {
        return Array.from(this._internals.states);
      }
      return [];
    }

    _syncInternals() {
      const parsed = this.getCapabilities();
      const islandId = this.getAttribute("island-id") || this.id || "web-island-1";
      const sandboxPolicy = this.getAttribute("sandbox-policy") || "allow-scripts";

      try {
        if ("role" in this._internals) {
          this._internals.role = "region";
        }
        if ("ariaLabel" in this._internals) {
          this._internals.ariaLabel = `Web Island ${islandId} (${parsed.tokens.length} capabilities)`;
        }
      } catch {
        // Ignore read-only ARIA properties in older engines.
      }

      if (this._internals?.states) {
        try {
          this._internals.states.delete("valid");
          this._internals.states.delete("invalid");
          this._internals.states.delete("restricted");
          this._internals.states.add(parsed.valid ? "valid" : "invalid");
          if (parsed.tokens.length === 0) {
            this._internals.states.add("restricted");
          }
        } catch {
          // CustomStateSet may not exist in older runtimes.
        }
      }

      const serialized = JSON.stringify({
        islandId,
        sandboxPolicy,
        capabilities: parsed.tokens
      });
      this._lastFormValue = serialized;

      if (typeof this._internals.setFormValue === "function") {
        this._internals.setFormValue(serialized);
      }
      if (typeof this._internals.setValidity === "function") {
        if (!parsed.valid) {
          this._internals.setValidity(
            { customError: true },
            `Invalid capability token(s): ${parsed.invalidTokens.join(", ")}`
          );
        } else {
          this._internals.setValidity({});
        }
      }
    }

    _renderShadow() {
      const doc = this.ownerDocument || env.document;
      if (!doc || !this._shadow) return;
      const parsed = this.getCapabilities();
      const islandId = this.getAttribute("island-id") || this.id || "web-island-1";
      const sandboxPolicy = this.getAttribute("sandbox-policy") || "allow-scripts";

      const style = doc.createElement("style");
      style.textContent = [
        ":host { display: block; border: 1px solid #cfc8b8; border-radius: 8px; background: #faf8f4; padding: 12px 14px; font-family: inherit; color: #161614; }",
        ".wi-head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; align-items: baseline; border-bottom: 1px solid #e4dfd3; padding-bottom: 8px; margin-bottom: 10px; }",
        ".wi-title { font-family: ui-monospace, monospace; font-size: 12px; font-weight: 600; }",
        ".wi-meta { font-family: ui-monospace, monospace; font-size: 11px; color: #57534e; }",
        ".wi-caps { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }",
        ".wi-chip { font-family: ui-monospace, monospace; font-size: 11px; padding: 2px 7px; border-radius: 4px; border: 1px solid #cfc8b8; background: #ffffff; color: #161614; }",
        ".wi-chip.bad { border-color: #991b1b; color: #991b1b; background: #fef2f2; }",
        ".wi-slot { font-size: 13px; color: #57534e; }"
      ].join("\n");

      const head = doc.createElement("div");
      head.className = "wi-head";
      const title = doc.createElement("span");
      title.className = "wi-title";
      title.textContent = `<web-island island-id="${islandId}">`;
      const meta = doc.createElement("span");
      meta.className = "wi-meta";
      meta.textContent = `sandbox="${sandboxPolicy}" | ${parsed.valid ? "valid" : "invalid"}`;
      head.append(title, meta);

      const capsRow = doc.createElement("div");
      capsRow.className = "wi-caps";
      if (parsed.tokens.length === 0 && parsed.invalidTokens.length === 0) {
        const emptyChip = doc.createElement("span");
        emptyChip.className = "wi-chip";
        emptyChip.textContent = "capabilities: none (fail-closed)";
        capsRow.append(emptyChip);
      } else {
        for (const token of parsed.tokens) {
          const chip = doc.createElement("span");
          chip.className = "wi-chip";
          chip.textContent = token;
          capsRow.append(chip);
        }
        for (const bad of parsed.invalidTokens) {
          const chip = doc.createElement("span");
          chip.className = "wi-chip bad";
          chip.textContent = `invalid:${bad}`;
          capsRow.append(chip);
        }
      }

      const slotWrap = doc.createElement("div");
      slotWrap.className = "wi-slot";
      const slot = doc.createElement("slot");
      slotWrap.append(slot);

      this._shadow.replaceChildren(style, head, capsRow, slotWrap);
    }
  }

  env.customElements.define("web-island", WebIslandElement);
  return {
    mode: "native-dom",
    tagName: "web-island",
    defined: true,
    ElementClass: WebIslandElement
  };
}

/**
 * Headless `<web-island>` model used in Node tests and non-DOM runtimes.
 * @param {{ islandId?: string, capabilities?: string, sandboxPolicy?: string, origin?: string }} [options]
 */
export function createHeadlessWebIsland(options = {}) {
  const attrs = new Map([
    ["island-id", options.islandId || "island-headless-1"],
    ["capabilities", options.capabilities ?? "theme resize tool:search"],
    ["sandbox-policy", options.sandboxPolicy || "allow-scripts"]
  ]);
  const internals = createElementInternalsShim({});

  function sync() {
    const parsed = parseCapabilityAllowlist(attrs.get("capabilities") || "");
    internals.role = "region";
    internals.ariaLabel = `Web Island ${attrs.get("island-id")} (${parsed.tokens.length} capabilities)`;
    internals.states.clear();
    internals.states.add(parsed.valid ? "valid" : "invalid");
    if (parsed.tokens.length === 0) {
      internals.states.add("restricted");
    }
    const payload = JSON.stringify({
      islandId: attrs.get("island-id"),
      sandboxPolicy: attrs.get("sandbox-policy"),
      capabilities: parsed.tokens
    });
    internals.setFormValue(payload);
    if (!parsed.valid) {
      internals.setValidity({ customError: true }, `Invalid capability token(s): ${parsed.invalidTokens.join(", ")}`);
    } else {
      internals.setValidity({});
    }
  }

  sync();

  return {
    tagName: "WEB-ISLAND",
    formAssociated: true,
    setAttribute(name, value) {
      attrs.set(name, String(value));
      sync();
    },
    getAttribute(name) {
      return attrs.get(name) ?? null;
    },
    getCapabilities() {
      return parseCapabilityAllowlist(attrs.get("capabilities") || "");
    },
    allows(cap) {
      return parseCapabilityAllowlist(attrs.get("capabilities") || "").allows(cap);
    },
    toFrameContract(targetOrigin) {
      return serializeFrameContract({
        islandId: attrs.get("island-id"),
        origin: targetOrigin || options.origin || "https://localhost",
        sandboxPolicy: attrs.get("sandbox-policy"),
        capabilitiesRaw: attrs.get("capabilities") || "",
        formValue: internals.getFormValue(),
        ariaState: {
          role: internals.role,
          ariaLabel: internals.ariaLabel,
          states: Array.from(internals.states)
        }
      });
    },
    getInternalsSnapshot() {
      const parsed = parseCapabilityAllowlist(attrs.get("capabilities") || "");
      return {
        hasNativeInternals: false,
        formAssociated: true,
        role: internals.role,
        ariaLabel: internals.ariaLabel,
        validityValid: internals.validity.valid,
        validationMessage: internals.validationMessage,
        formValue: internals.getFormValue(),
        capabilities: parsed.tokens,
        invalidCapabilities: parsed.invalidTokens,
        states: Array.from(internals.states)
      };
    }
  };
}

/**
 * Parses an RFC 9651 Structured Field Inner List representing a `Connection-Allowlist` header.
 * Fails closed (`mode: "deny-all"`, `failClosed: true`) on empty `()` OR malformed syntax.
 * @param {string | null | undefined} headerValue
 * @param {string} [responseOrigin]
 */
export function parseConnectionAllowlistHeader(headerValue, responseOrigin = "https://localhost") {
  if (typeof headerValue !== "string") {
    return {
      valid: false,
      failClosed: true,
      mode: "deny-all",
      patterns: [],
      reportTo: null,
      raw: "",
      reason: "Missing Connection-Allowlist header; failing closed"
    };
  }
  const trimmed = headerValue.trim();
  if (!trimmed.startsWith("(")) {
    return {
      valid: false,
      failClosed: true,
      mode: "deny-all",
      patterns: [],
      reportTo: null,
      raw: trimmed,
      reason: "Malformed Structured Field Inner List: must begin with '('"
    };
  }

  // Scan inner list respecting quoted strings.
  let idx = 1;
  let inQuotes = false;
  let escaped = false;
  let closeIdx = -1;
  while (idx < trimmed.length) {
    const ch = trimmed[idx];
    if (inQuotes) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === "\"") {
        inQuotes = false;
      }
    } else if (ch === "\"") {
      inQuotes = true;
    } else if (ch === ")") {
      closeIdx = idx;
      break;
    }
    idx += 1;
  }

  if (closeIdx === -1) {
    return {
      valid: false,
      failClosed: true,
      mode: "deny-all",
      patterns: [],
      reportTo: null,
      raw: trimmed,
      reason: "Malformed Structured Field Inner List: missing closing ')'"
    };
  }

  const innerContent = trimmed.slice(1, closeIdx).trim();
  const trailing = trimmed.slice(closeIdx + 1).trim();

  let reportTo = null;
  if (trailing.length > 0) {
    if (!trailing.startsWith(";")) {
      return {
        valid: false,
        failClosed: true,
        mode: "deny-all",
        patterns: [],
        reportTo: null,
        raw: trimmed,
        reason: `Unexpected trailing characters after inner list: "${trailing}"`
      };
    }
    const params = trailing.slice(1).split(";").map((s) => s.trim()).filter(Boolean);
    for (const param of params) {
      const eqIdx = param.indexOf("=");
      if (eqIdx <= 0) {
        return {
          valid: false,
          failClosed: true,
          mode: "deny-all",
          patterns: [],
          reportTo: null,
          raw: trimmed,
          reason: `Malformed parameter "${param}"`
        };
      }
      const key = param.slice(0, eqIdx).trim();
      let val = param.slice(eqIdx + 1).trim();
      if (val.startsWith("\"") && val.endsWith("\"") && val.length >= 2) {
        val = val.slice(1, -1);
      }
      if (key === "report-to") {
        if (!SF_TOKEN_RE.test(val)) {
          return {
            valid: false,
            failClosed: true,
            mode: "deny-all",
            patterns: [],
            reportTo: null,
            raw: trimmed,
            reason: `Invalid report-to endpoint token "${val}"`
          };
        }
        reportTo = val;
      }
    }
  }

  if (innerContent.length === 0) {
    return {
      valid: true,
      failClosed: true,
      mode: "deny-all",
      patterns: [],
      reportTo,
      raw: trimmed,
      reason: "Empty inner list () revokes all outbound network connections"
    };
  }

  // Tokenize items inside (...) separated by ASCII spaces.
  /** @type {Array<{ kind: string, raw: string, pattern: string }>} */
  const patterns = [];
  let cursor = 0;
  while (cursor < innerContent.length) {
    while (cursor < innerContent.length && innerContent[cursor] === " ") {
      cursor += 1;
    }
    if (cursor >= innerContent.length) break;

    if (innerContent[cursor] === "\"") {
      cursor += 1;
      let str = "";
      let esc = false;
      let closed = false;
      while (cursor < innerContent.length) {
        const ch = innerContent[cursor];
        cursor += 1;
        if (esc) {
          str += ch;
          esc = false;
        } else if (ch === "\\") {
          esc = true;
        } else if (ch === "\"") {
          closed = true;
          break;
        } else {
          str += ch;
        }
      }
      if (!closed || !isValidUrlPatternString(str)) {
        return {
          valid: false,
          failClosed: true,
          mode: "deny-all",
          patterns: [],
          reportTo: null,
          raw: trimmed,
          reason: `Invalid URLPattern string "${str}" in Connection-Allowlist`
        };
      }
      patterns.push({ kind: "url-pattern", raw: `"${str}"`, pattern: str });
    } else {
      let end = cursor;
      while (end < innerContent.length && innerContent[end] !== " ") {
        end += 1;
      }
      const token = innerContent.slice(cursor, end);
      cursor = end;
      if (token === "response-origin") {
        let originNormalized = responseOrigin;
        try {
          originNormalized = new URL(responseOrigin).origin;
        } catch {
          return {
            valid: false,
            failClosed: true,
            mode: "deny-all",
            patterns: [],
            reportTo: null,
            raw: trimmed,
            reason: `Invalid responseOrigin "${responseOrigin}"`
          };
        }
        patterns.push({
          kind: "response-origin",
          raw: "response-origin",
          pattern: `${originNormalized}/*`
        });
      } else {
        return {
          valid: false,
          failClosed: true,
          mode: "deny-all",
          patterns: [],
          reportTo: null,
          raw: trimmed,
          reason: `Unsupported unquoted token "${token}" in Connection-Allowlist`
        };
      }
    }
  }

  return {
    valid: true,
    failClosed: false,
    mode: "allowlist",
    patterns,
    reportTo,
    raw: trimmed,
    reason: `Parsed ${patterns.length} allowlist pattern(s)`
  };
}

function isValidUrlPatternString(patternStr) {
  if (!patternStr || typeof patternStr !== "string") return false;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(patternStr)) return false;
  return !/\s/.test(patternStr);
}

/**
 * Parses CSP `connect-src` (falling back to `default-src` when `connect-src` is omitted).
 * @param {string | null | undefined} cspHeader
 * @param {string} [selfOrigin]
 */
export function parseCspConnectSrc(cspHeader, selfOrigin = "https://localhost") {
  if (!cspHeader || typeof cspHeader !== "string" || cspHeader.trim().length === 0) {
    return { active: false, directive: null, mode: "unrestricted", sources: [] };
  }

  const directives = new Map();
  for (const part of cspHeader.split(";")) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const name = tokens[0].toLowerCase();
    directives.set(name, tokens.slice(1));
  }

  const usedDirective = directives.has("connect-src")
    ? "connect-src"
    : directives.has("default-src")
      ? "default-src"
      : null;

  if (!usedDirective) {
    return { active: false, directive: null, mode: "unrestricted", sources: [] };
  }

  const tokens = directives.get(usedDirective) || [];
  if (tokens.length === 0 || tokens.includes("'none'")) {
    return { active: true, directive: usedDirective, mode: "deny-all", sources: [] };
  }
  if (tokens.includes("*")) {
    return { active: true, directive: usedDirective, mode: "wildcard", sources: ["*"] };
  }

  const sources = [];
  for (const tok of tokens) {
    if (tok === "'self'") {
      try {
        sources.push(`${new URL(selfOrigin).origin}/*`);
      } catch {
        // Ignore invalid selfOrigin.
      }
    } else if (!tok.startsWith("'")) {
      sources.push(tok);
    }
  }
  return { active: true, directive: usedDirective, mode: "allowlist", sources };
}

/**
 * Matches a concrete target URL against a URLPattern-style string or CSP source expression.
 * @param {string} patternStr
 * @param {URL} targetUrl
 * @returns {boolean}
 */
function matchesPattern(patternStr, targetUrl) {
  if (patternStr === "*") return true;
  // Scheme-only CSP expression like "https:" or "wss:"
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:$/.test(patternStr)) {
    return targetUrl.protocol === patternStr.toLowerCase();
  }

  if (typeof globalThis.URLPattern === "function") {
    try {
      const pat = new globalThis.URLPattern(patternStr);
      if (pat.test(targetUrl.href)) {
        return true;
      }
    } catch {
      // Fall through to deterministic matcher for CSP host/wildcard patterns.
    }
  }

  try {
    const normalized = patternStr.includes("://") ? patternStr : `https://${patternStr}`;
    const schemeSep = normalized.indexOf("://");
    const patProto = normalized.slice(0, schemeSep).toLowerCase() + ":";
    if (patProto !== targetUrl.protocol) return false;

    const rest = normalized.slice(schemeSep + 3);
    const slashIdx = rest.indexOf("/");
    const patAuthority = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
    const patPath = slashIdx === -1 ? "/*" : rest.slice(slashIdx);

    const [patHost, patPort] = patAuthority.split(":");
    if (patPort && patPort !== "*" && (targetUrl.port || defaultPortFor(targetUrl.protocol)) !== patPort) {
      return false;
    }

    const hostLower = targetUrl.hostname.toLowerCase();
    const patHostLower = patHost.toLowerCase();
    if (patHostLower.startsWith("*.")) {
      const suffix = patHostLower.slice(1); // ".example.com"
      if (!hostLower.endsWith(suffix) || hostLower.length <= suffix.length) {
        return false;
      }
    } else if (patHostLower !== "*" && patHostLower !== hostLower) {
      return false;
    }

    if (patPath === "/*" || patPath === "*") {
      return true;
    }
    const escaped = patPath
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*");
    return new RegExp(`^${escaped}$`).test(targetUrl.pathname + targetUrl.search);
  } catch {
    return false;
  }
}

function defaultPortFor(protocol) {
  if (protocol === "https:" || protocol === "wss:") return "443";
  if (protocol === "http:" || protocol === "ws:") return "80";
  return "";
}

/**
 * Evaluates a target URL against parsed `Connection-Allowlist` and optional `CSP connect-src`.
 * @param {ReturnType<typeof parseConnectionAllowlistHeader>} allowlistPolicy
 * @param {string} targetUrlString
 * @param {ReturnType<typeof parseCspConnectSrc>} [cspPolicy]
 */
export function evaluateEgressRequest(allowlistPolicy, targetUrlString, cspPolicy) {
  let targetUrl;
  try {
    targetUrl = new URL(targetUrlString);
  } catch {
    return {
      allowed: false,
      blockedBy: "invalid-url",
      matchedPattern: null,
      reason: `Invalid target URL "${String(targetUrlString)}"`
    };
  }

  if (targetUrl.protocol === "about:" || targetUrl.protocol === "data:" || targetUrl.protocol === "blob:") {
    return {
      allowed: true,
      blockedBy: null,
      matchedPattern: `${targetUrl.protocol} (local-scheme-exempt)`,
      reason: `Local scheme ${targetUrl.protocol} is exempt from Connection-Allowlist egress restrictions`
    };
  }

  if (!allowlistPolicy || allowlistPolicy.mode === "deny-all") {
    return {
      allowed: false,
      blockedBy: "connection-allowlist",
      matchedPattern: null,
      reason: allowlistPolicy?.reason || "Blocked by empty/fail-closed Connection-Allowlist"
    };
  }

  const matched = allowlistPolicy.patterns.find((p) => matchesPattern(p.pattern, targetUrl));
  if (!matched) {
    return {
      allowed: false,
      blockedBy: "connection-allowlist",
      matchedPattern: null,
      reason: `Destination ${targetUrl.origin} is not permitted by Connection-Allowlist`
    };
  }

  if (cspPolicy && cspPolicy.active) {
    if (cspPolicy.mode === "deny-all") {
      return {
        allowed: false,
        blockedBy: `csp:${cspPolicy.directive}`,
        matchedPattern: null,
        reason: `Blocked by CSP ${cspPolicy.directive} 'none'`
      };
    }
    if (cspPolicy.mode === "allowlist") {
      const cspMatch = cspPolicy.sources.find((src) => matchesPattern(src, targetUrl));
      if (!cspMatch) {
        return {
          allowed: false,
          blockedBy: `csp:${cspPolicy.directive}`,
          matchedPattern: null,
          reason: `Destination ${targetUrl.origin} is blocked by CSP ${cspPolicy.directive}`
        };
      }
    }
  }

  return {
    allowed: true,
    blockedBy: null,
    matchedPattern: matched.raw,
    reason: `Matched Connection-Allowlist entry ${matched.raw}`
  };
}

/**
 * Creates an interactive egress guard wrapping `fetch` with Connection-Allowlist + CSP enforcement.
 * @param {{
 *   headerValue: string,
 *   cspHeader?: string,
 *   responseOrigin?: string,
 *   enforce?: boolean,
 *   fetchImpl?: typeof fetch,
 *   onViolation?: (report: any) => void
 * }} options
 */
export function createEgressGuard(options) {
  const responseOrigin = options.responseOrigin || "https://localhost";
  const policy = parseConnectionAllowlistHeader(options.headerValue, responseOrigin);
  const cspPolicy = parseCspConnectSrc(options.cspHeader, responseOrigin);
  const enforce = Boolean(options.enforce);
  /** @type {Array<Record<string, any>>} */
  const violations = [];

  function evaluate(inputUrl) {
    const resolved = new URL(String(inputUrl), responseOrigin).href;
    const decision = evaluateEgressRequest(policy, resolved, cspPolicy);
    if (!decision.allowed) {
      const report = {
        type: decision.blockedBy?.startsWith("csp:") ? "csp-violation" : "connection-allowlist",
        blockedUrl: resolved,
        effectiveDirective: "connect-src",
        reportTo: policy.reportTo,
        reason: decision.reason,
        timestamp: new Date().toISOString()
      };
      violations.push(report);
      if (typeof options.onViolation === "function") {
        options.onViolation(report);
      }
    }
    return decision;
  }

  async function guardedFetch(input, init) {
    const urlStr = typeof input === "string" ? input : input?.url || String(input);
    const decision = evaluate(urlStr);
    if (!decision.allowed && enforce) {
      throw new TypeError(`Egress blocked by declarative-egress-guard (${decision.blockedBy}): ${decision.reason}`);
    }
    if (typeof options.fetchImpl === "function") {
      return options.fetchImpl(input, init);
    }
    return {
      ok: decision.allowed,
      status: decision.allowed ? 200 : 0,
      dryRunBlocked: !decision.allowed,
      decision
    };
  }

  return {
    policy,
    cspPolicy,
    violations,
    evaluate,
    guardedFetch
  };
}

/**
 * Runs structured conformance assertions across all 3 emerging specs and captures
 * `performance.now()` + `PerformanceObserver` marks and measures.
 * @param {{
 *   navigator?: any,
 *   window?: any,
 *   document?: any,
 *   customElements?: any,
 *   HTMLElement?: any,
 *   performance?: any,
 *   PerformanceObserver?: any,
 *   ReportingObserver?: any,
 *   origin?: string,
 *   probeResult?: { headerValue?: string, nativeEnforced?: boolean, reports?: any[] }
 * }} [runtimeEnv]
 */
export async function runSpecConformanceSuite(runtimeEnv = {}) {
  const perf = runtimeEnv.performance || globalThis.performance;
  const PerfObserverCtor = runtimeEnv.PerformanceObserver || globalThis.PerformanceObserver;
  const targetNav = runtimeEnv.navigator || (typeof globalThis.navigator !== "undefined" ? globalThis.navigator : {});
  const origin = runtimeEnv.origin || runtimeEnv.window?.location?.origin || "https://spec-polyfill-browser.local";

  /** @type {Array<{ entryType: string, name: string, startTime: number, duration: number }>} */
  const observedEntries = [];
  let observer = null;
  if (typeof PerfObserverCtor === "function") {
    try {
      observer = new PerfObserverCtor((list) => {
        for (const entry of list.getEntries()) {
          observedEntries.push({
            entryType: entry.entryType,
            name: entry.name,
            startTime: Number(entry.startTime.toFixed(3)),
            duration: Number(entry.duration.toFixed(3))
          });
        }
      });
      observer.observe({ entryTypes: ["mark", "measure"] });
    } catch {
      observer = null;
    }
  }

  const suiteStart = nowMs(perf);
  safeMark(perf, "spec:suite:start");

  const suites = [];
  suites.push(await runModelContextSuite(targetNav, perf));
  suites.push(runWebIslandSuite(runtimeEnv, origin, perf));
  suites.push(await runEgressGuardSuite(runtimeEnv, origin, perf));

  safeMark(perf, "spec:suite:end");
  const totalMeasureMs = safeMeasure(perf, "spec:suite:total", "spec:suite:start", "spec:suite:end");
  const suiteEnd = nowMs(perf);

  // Give PerformanceObserver microtask queue a tick to deliver buffered callbacks if supported.
  await Promise.resolve();
  if (observer && typeof observer.takeRecords === "function") {
    try {
      for (const entry of observer.takeRecords()) {
        observedEntries.push({
          entryType: entry.entryType,
          name: entry.name,
          startTime: Number(entry.startTime.toFixed(3)),
          duration: Number(entry.duration.toFixed(3))
        });
      }
    } catch {
      // Ignore if takeRecords is unavailable.
    }
  }
  if (observer && typeof observer.disconnect === "function") {
    try {
      observer.disconnect();
    } catch {
      // Ignore disconnect errors.
    }
  }

  const totalAssertions = suites.reduce((acc, s) => acc + s.totalCount, 0);
  const passedAssertions = suites.reduce((acc, s) => acc + s.passedCount, 0);
  const failedAssertions = totalAssertions - passedAssertions;
  const overheadMs = Number((totalMeasureMs ?? Math.max(0, suiteEnd - suiteStart)).toFixed(3));

  const marks = deduplicateEntries(observedEntries.filter((e) => e.entryType === "mark"));
  const measures = deduplicateEntries(observedEntries.filter((e) => e.entryType === "measure"));

  return {
    suites,
    totalAssertions,
    passedAssertions,
    failedAssertions,
    overheadMs,
    marks,
    measures,
    timestamp: new Date().toISOString()
  };
}

function deduplicateEntries(entries) {
  const seen = new Set();
  const out = [];
  for (const e of entries) {
    const key = `${e.entryType}:${e.name}:${e.startTime}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(e);
    }
  }
  return out;
}

async function runModelContextSuite(targetNav, perf) {
  const meta = SPEC_PROPOSALS[0];
  const t0 = nowMs(perf);
  safeMark(perf, "spec:navigator-modelcontext:start");

  const hasNative = Boolean(targetNav?.modelContext && typeof targetNav.modelContext.registerTool === "function");
  const sandboxNav = {};
  const installed = installModelContextPolyfill(sandboxNav, { performance: perf });
  const registry = installed.api;

  const assertions = [];

  // 1. Surface detect
  assertions.push({
    id: "mc-surface-detect",
    label: meta.assertions[0].label,
    expected: "Either native navigator.modelContext or polyfill registry active",
    actual: hasNative ? "native navigator.modelContext detected" : "polyfill registry installed (native absent)",
    passed: Boolean(registry && typeof registry.registerTool === "function"),
    mode: hasNative ? "native" : "polyfill",
    durationMs: 0,
    detail: hasNative ? "Native surface found on navigator.modelContext" : "Polyfill attached registerTool/provideContext/clearContext"
  });

  // 2. Register and list
  const tReg0 = nowMs(perf);
  const controller = new AbortController();
  let executedCount = 0;
  registry.registerTool(
    {
      name: "search_docs",
      description: "Search indexed documentation entries by keyword.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", minLength: 2 },
          limit: { type: "integer", minimum: 1, maximum: 20 }
        },
        required: ["query"],
        additionalProperties: false
      },
      execute: async ({ query, limit = 5 }) => {
        executedCount += 1;
        return { query, limit, matches: [`doc:${query}`] };
      }
    },
    { signal: controller.signal }
  );
  const listed = registry.listTools();
  const regPassed = listed.length === 1 && listed[0].name === "search_docs" && listed[0].inputSchema.required.includes("query");
  assertions.push({
    id: "mc-register-and-list",
    label: meta.assertions[1].label,
    expected: "listTools() exposes search_docs with required query schema",
    actual: `${listed.length} tool(s): ${listed.map((t) => t.name).join(", ")}`,
    passed: regPassed,
    mode: "polyfill",
    durationMs: Number((nowMs(perf) - tReg0).toFixed(3)),
    detail: "Registered with AbortSignal lifecycle binding"
  });

  // 3. Valid schema invocation
  const tExec0 = nowMs(perf);
  const validRes = await registry.executeTool("search_docs", { query: "webmcp", limit: 3 });
  const validPassed = validRes.output?.matches?.[0] === "doc:webmcp" && executedCount === 1;
  assertions.push({
    id: "mc-schema-valid-exec",
    label: meta.assertions[2].label,
    expected: "executeTool returns matches for valid input",
    actual: JSON.stringify(validRes.output),
    passed: validPassed,
    mode: "polyfill",
    durationMs: Number((nowMs(perf) - tExec0).toFixed(3)),
    detail: `Dispatched in ${validRes.durationMs.toFixed(3)} ms`
  });

  // 4. Invalid schema rejection BEFORE execute()
  const tInv0 = nowMs(perf);
  let rejectedCleanly = false;
  let rejectMessage = "";
  try {
    await registry.executeTool("search_docs", { limit: 99, unexpected: true });
  } catch (err) {
    rejectedCleanly = err instanceof SchemaValidationError && executedCount === 1;
    rejectMessage = err instanceof Error ? err.message : String(err);
  }
  assertions.push({
    id: "mc-schema-invalid-reject",
    label: meta.assertions[3].label,
    expected: "SchemaValidationError thrown; execute() invocation count stays 1",
    actual: rejectedCleanly ? rejectMessage : `Unexpectedly succeeded or invoked (${executedCount})`,
    passed: rejectedCleanly,
    mode: "polyfill",
    durationMs: Number((nowMs(perf) - tInv0).toFixed(3)),
    detail: "Schema check runs synchronously before invoking execute()"
  });

  // 5. AbortSignal + provideContext + clearContext
  const tLife0 = nowMs(perf);
  controller.abort();
  const afterAbortCount = registry.listTools().length;
  registry.provideContext({
    tools: [
      {
        name: "ping_island",
        description: "Ping active island",
        inputSchema: { type: "object", properties: {} },
        execute: async () => ({ pong: true })
      }
    ]
  });
  const afterProvideCount = registry.listTools().length;
  registry.clearContext();
  const afterClearCount = registry.listTools().length;
  const lifePassed = afterAbortCount === 0 && afterProvideCount === 1 && afterClearCount === 0;
  assertions.push({
    id: "mc-lifecycle-abort-and-provide",
    label: meta.assertions[4].label,
    expected: "abort -> 0 tools; provideContext -> 1 tool; clearContext -> 0 tools",
    actual: `abort=${afterAbortCount}, provide=${afterProvideCount}, clear=${afterClearCount}`,
    passed: lifePassed,
    mode: "polyfill",
    durationMs: Number((nowMs(perf) - tLife0).toFixed(3)),
    detail: "Supports granular AbortSignal cleanup alongside provideContext/clearContext"
  });

  safeMark(perf, "spec:navigator-modelcontext:end");
  const measureDurationMs = safeMeasure(
    perf,
    "spec:navigator-modelcontext",
    "spec:navigator-modelcontext:start",
    "spec:navigator-modelcontext:end"
  );
  const durationMs = Number((measureDurationMs ?? Math.max(0, nowMs(perf) - t0)).toFixed(3));
  const passedCount = assertions.filter((a) => a.passed).length;

  return {
    id: meta.id,
    title: meta.title,
    shortLabel: meta.shortLabel,
    specUrl: meta.specUrl,
    essays: meta.essays,
    nativeSupport: hasNative ? "native" : "absent",
    polyfillActive: true,
    executionMode: hasNative ? "native+polyfill" : "polyfill",
    durationMs,
    measureName: "spec:navigator-modelcontext",
    measureDurationMs: measureDurationMs !== null ? Number(measureDurationMs.toFixed(3)) : null,
    passedCount,
    totalCount: assertions.length,
    assertions
  };
}

function runWebIslandSuite(runtimeEnv, origin, perf) {
  const meta = SPEC_PROPOSALS[1];
  const t0 = nowMs(perf);
  safeMark(perf, "spec:web-island-element:start");

  const doc = runtimeEnv.document || (typeof globalThis.document !== "undefined" ? globalThis.document : null);
  const customElementsReg = runtimeEnv.customElements || (typeof globalThis.customElements !== "undefined" ? globalThis.customElements : null);
  const HtmlElementCtor = runtimeEnv.HTMLElement || (typeof globalThis.HTMLElement !== "undefined" ? globalThis.HTMLElement : null);
  const hasNativeCustomElements = Boolean(doc && customElementsReg && HtmlElementCtor);
  const hasNativeInternals = Boolean(HtmlElementCtor && typeof HtmlElementCtor.prototype?.attachInternals === "function");

  const defResult = defineWebIslandElement({
    document: doc,
    customElements: customElementsReg,
    HTMLElement: HtmlElementCtor,
    location: { origin }
  });

  let island;
  let formPassed = false;
  let formDetail = "";
  if (hasNativeCustomElements && doc) {
    island = doc.createElement("web-island");
    island.setAttribute("island-id", "conformance-island");
    island.setAttribute("name", "island_contract");
    island.setAttribute("capabilities", "theme resize tool:search");
    if (typeof globalThis.FormData === "function") {
      const form = doc.createElement("form");
      form.append(island);
      const fd = new globalThis.FormData(form);
      const val = fd.get("island_contract");
      formPassed = typeof val === "string" && val.includes("tool:search");
      formDetail = `FormData("island_contract")=${String(val)}`;
    } else {
      const snap = island.getInternalsSnapshot();
      formPassed = typeof snap.formValue === "string" && snap.formValue.includes("tool:search");
      formDetail = `Internals formValue=${String(snap.formValue)}`;
    }
  } else {
    island = defResult.createInstance({
      islandId: "conformance-island",
      capabilities: "theme resize tool:search",
      origin
    });
    const snap = island.getInternalsSnapshot();
    formPassed = typeof snap.formValue === "string" && snap.formValue.includes("tool:search");
    formDetail = `Headless ElementInternals formValue=${String(snap.formValue)}`;
  }

  const snap = island.getInternalsSnapshot();
  const assertions = [];

  // 1. CustomElementRegistry define
  assertions.push({
    id: "wi-registry-define",
    label: meta.assertions[0].label,
    expected: "web-island element registered or headless shim active",
    actual: hasNativeCustomElements ? `defined=${defResult.defined} in customElements` : "headless custom element shim active",
    passed: hasNativeCustomElements ? Boolean(customElementsReg.get("web-island")) : Boolean(island),
    mode: hasNativeCustomElements ? "native" : "polyfill",
    durationMs: 0,
    detail: `mode=${defResult.mode}`
  });

  // 2. ElementInternals ARIA & validity
  const internalsPassed = snap.formAssociated === true && snap.validityValid === true && snap.role === "region";
  assertions.push({
    id: "wi-element-internals",
    label: meta.assertions[1].label,
    expected: "formAssociated=true, role='region', validityValid=true",
    actual: `formAssociated=${snap.formAssociated}, role=${snap.role}, valid=${snap.validityValid}, nativeInternals=${snap.hasNativeInternals}`,
    passed: internalsPassed,
    mode: snap.hasNativeInternals ? "native" : "polyfill",
    durationMs: 0,
    detail: `ariaLabel="${String(snap.ariaLabel)}"`
  });

  // 3. Capability parse & fail-closed denial
  const badParsed = parseCapabilityAllowlist("theme invalid!cap");
  const capPassed =
    island.allows("theme") === true &&
    island.allows("tool:search") === true &&
    island.allows("tool:delete") === false &&
    badParsed.valid === false;
  assertions.push({
    id: "wi-capability-parse",
    label: meta.assertions[2].label,
    expected: "allows(tool:search)=true, allows(tool:delete)=false, malformed token rejected",
    actual: `tool:search=${island.allows("tool:search")}, tool:delete=${island.allows("tool:delete")}, badValid=${badParsed.valid}`,
    passed: capPassed,
    mode: "polyfill",
    durationMs: 0,
    detail: `Parsed capabilities: ${snap.capabilities.join(", ")}`
  });

  // 4. Form participation
  assertions.push({
    id: "wi-form-participation",
    label: meta.assertions[3].label,
    expected: "Form participation carries serialized capabilities JSON",
    actual: formDetail,
    passed: formPassed,
    mode: hasNativeInternals ? "native" : "polyfill",
    durationMs: 0,
    detail: "setFormValue updates host form submission payload"
  });

  // 5. Cross-frame contract serialization & origin verification
  const contract = island.toFrameContract(origin);
  const validVerify = verifyFrameContractMessage(contract, origin, "conformance-island");
  const badOriginVerify = verifyFrameContractMessage(contract, "https://untrusted.invalid", "conformance-island");
  const framePassed = validVerify.valid === true && badOriginVerify.valid === false;
  assertions.push({
    id: "wi-frame-contract-serialize",
    label: meta.assertions[4].label,
    expected: "Same-origin contract verified; untrusted origin rejected",
    actual: `sameOrigin=${validVerify.valid}, untrustedOrigin=${badOriginVerify.valid} (${badOriginVerify.reason})`,
    passed: framePassed,
    mode: "polyfill",
    durationMs: 0,
    detail: `Contract type=${contract.type} v${contract.version}`
  });

  safeMark(perf, "spec:web-island-element:end");
  const measureDurationMs = safeMeasure(
    perf,
    "spec:web-island-element",
    "spec:web-island-element:start",
    "spec:web-island-element:end"
  );
  const durationMs = Number((measureDurationMs ?? Math.max(0, nowMs(perf) - t0)).toFixed(3));
  const passedCount = assertions.filter((a) => a.passed).length;

  return {
    id: meta.id,
    title: meta.title,
    shortLabel: meta.shortLabel,
    specUrl: meta.specUrl,
    essays: meta.essays,
    nativeSupport: hasNativeCustomElements && hasNativeInternals ? "partial" : "absent",
    polyfillActive: true,
    executionMode: hasNativeCustomElements ? "native+polyfill" : "polyfill",
    durationMs,
    measureName: "spec:web-island-element",
    measureDurationMs: measureDurationMs !== null ? Number(measureDurationMs.toFixed(3)) : null,
    passedCount,
    totalCount: assertions.length,
    assertions
  };
}

async function runEgressGuardSuite(runtimeEnv, origin, perf) {
  const meta = SPEC_PROPOSALS[2];
  const t0 = nowMs(perf);
  safeMark(perf, "spec:declarative-egress-guard:start");

  const hasReportingObserver = typeof (runtimeEnv.ReportingObserver || globalThis.ReportingObserver) === "function";
  const nativeProbeEnforced = Boolean(runtimeEnv.probeResult?.nativeEnforced);

  const assertions = [];

  // 1. Empty Connection-Allowlist: () fail-closed
  const emptyPolicy = parseConnectionAllowlistHeader("()", origin);
  const emptyDecision = evaluateEgressRequest(emptyPolicy, "https://evil.invalid/exfiltrate");
  const emptySameOriginDecision = evaluateEgressRequest(emptyPolicy, `${origin}/api/specs`);
  assertions.push({
    id: "egress-empty-fail-closed",
    label: meta.assertions[0].label,
    expected: "mode=deny-all; external and same-origin blocked under ()",
    actual: `mode=${emptyPolicy.mode}, externalAllowed=${emptyDecision.allowed}, sameOriginAllowed=${emptySameOriginDecision.allowed}`,
    passed: emptyPolicy.valid && emptyPolicy.mode === "deny-all" && !emptyDecision.allowed && !emptySameOriginDecision.allowed,
    mode: nativeProbeEnforced ? "native+polyfill" : "polyfill",
    durationMs: 0,
    detail: emptyPolicy.reason
  });

  // 2. Malformed header fail-closed
  const badPolicy = parseConnectionAllowlistHeader('(response-origin "https://unclosed', origin);
  const badDecision = evaluateEgressRequest(badPolicy, `${origin}/api/specs`);
  assertions.push({
    id: "egress-malformed-fail-closed",
    label: meta.assertions[1].label,
    expected: "valid=false, failClosed=true, mode=deny-all",
    actual: `valid=${badPolicy.valid}, failClosed=${badPolicy.failClosed}, allowed=${badDecision.allowed}`,
    passed: !badPolicy.valid && badPolicy.failClosed && badPolicy.mode === "deny-all" && !badDecision.allowed,
    mode: "polyfill",
    durationMs: 0,
    detail: badPolicy.reason
  });

  // 3. response-origin + URLPattern matching
  const allowPolicy = parseConnectionAllowlistHeader(
    '(response-origin "https://api.example.com/*"); report-to=egress',
    origin
  );
  const okSelf = evaluateEgressRequest(allowPolicy, `${origin}/api/specs`);
  const okApi = evaluateEgressRequest(allowPolicy, "https://api.example.com/v1/tools");
  const blockedOther = evaluateEgressRequest(allowPolicy, "https://tracker.invalid/beacon");
  assertions.push({
    id: "egress-response-origin-match",
    label: meta.assertions[2].label,
    expected: "response-origin + api.example.com allowed; tracker.invalid blocked",
    actual: `self=${okSelf.allowed}, api=${okApi.allowed}, tracker=${blockedOther.allowed}, reportTo=${allowPolicy.reportTo}`,
    passed: allowPolicy.valid && okSelf.allowed && okApi.allowed && !blockedOther.allowed && allowPolicy.reportTo === "egress",
    mode: "polyfill",
    durationMs: 0,
    detail: `Patterns: ${allowPolicy.patterns.map((p) => p.raw).join(", ")}`
  });

  // 4. CSP connect-src intersection
  const cspPolicy = parseCspConnectSrc("default-src 'none'; connect-src 'self'", origin);
  const cspSelf = evaluateEgressRequest(allowPolicy, `${origin}/api/specs`, cspPolicy);
  const cspExternal = evaluateEgressRequest(allowPolicy, "https://api.example.com/v1/tools", cspPolicy);
  assertions.push({
    id: "egress-csp-connect-src",
    label: meta.assertions[3].label,
    expected: "Intersection allows self and blocks https://api.example.com under CSP connect-src 'self'",
    actual: `self=${cspSelf.allowed}, external=${cspExternal.allowed} (${cspExternal.blockedBy})`,
    passed: cspSelf.allowed === true && cspExternal.allowed === false && cspExternal.blockedBy === "csp:connect-src",
    mode: "polyfill",
    durationMs: 0,
    detail: "Both Connection-Allowlist and CSP connect-src must permit an outbound URL"
  });

  // 5. Guarded fetch enforcement + violation reporting
  const captured = [];
  const guard = createEgressGuard({
    headerValue: "()",
    responseOrigin: origin,
    enforce: true,
    onViolation: (r) => captured.push(r)
  });
  let threwTypeError = false;
  try {
    await guard.guardedFetch("https://exfil.invalid/collect");
  } catch (err) {
    threwTypeError = err instanceof TypeError;
  }
  assertions.push({
    id: "egress-guarded-fetch-block",
    label: meta.assertions[4].label,
    expected: "guardedFetch throws TypeError and records 1 violation report",
    actual: `threwTypeError=${threwTypeError}, violations=${captured.length}, reportingObserver=${hasReportingObserver}`,
    passed: threwTypeError && captured.length === 1 && captured[0].type === "connection-allowlist",
    mode: nativeProbeEnforced ? "native+polyfill" : "polyfill",
    durationMs: 0,
    detail: captured[0]?.reason || "No violation recorded"
  });

  safeMark(perf, "spec:declarative-egress-guard:end");
  const measureDurationMs = safeMeasure(
    perf,
    "spec:declarative-egress-guard",
    "spec:declarative-egress-guard:start",
    "spec:declarative-egress-guard:end"
  );
  const durationMs = Number((measureDurationMs ?? Math.max(0, nowMs(perf) - t0)).toFixed(3));
  const passedCount = assertions.filter((a) => a.passed).length;

  return {
    id: meta.id,
    title: meta.title,
    shortLabel: meta.shortLabel,
    specUrl: meta.specUrl,
    essays: meta.essays,
    nativeSupport: nativeProbeEnforced ? "native" : hasReportingObserver ? "partial" : "absent",
    polyfillActive: true,
    executionMode: nativeProbeEnforced ? "native+polyfill" : "polyfill",
    durationMs,
    measureName: "spec:declarative-egress-guard",
    measureDurationMs: measureDurationMs !== null ? Number(measureDurationMs.toFixed(3)) : null,
    passedCount,
    totalCount: assertions.length,
    assertions
  };
}

function structuredCloneSafe(value) {
  if (typeof globalThis.structuredClone === "function") {
    try {
      return globalThis.structuredClone(value);
    } catch {
      // Fallback for values containing functions or non-cloneable internals.
    }
  }
  return JSON.parse(JSON.stringify(value));
}
