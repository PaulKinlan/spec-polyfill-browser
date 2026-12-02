// Shared proposal metadata and deterministic timing/cloning helpers.
// Runs identically in Cloudflare Workers, Node tests, and browsers.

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
      "Uses Baseline Custom Elements v1, ElementInternals (formAssociated, ARIA states, CustomStateSet), adoptedStyleSheets, and a sandboxed <iframe> to formalize capability-scoped embedded islands.",
    polyfillStrategy:
      "Defines <web-island> over HTMLElement + attachInternals() + CSP-safe adoptedStyleSheets + sandbox=\"allow-scripts\" <iframe> (with headless fallback in non-DOM runtimes), parses capabilities=\"theme resize tool:search\", validates tokens, binds form value/validity, and verifies cross-frame contract origin envelopes.",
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
      "Connection-Allowlist is a WICG proposal enforcing deny-by-default outbound connection lists via HTTP headers. CSP connect-src and ReportingObserver are widely supported, while Connection-Allowlist: (); report-to=allowlist enforcement depends on engine support.",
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

/**
 * Safe timing helper returning monotonic milliseconds when available.
 * @param {{ now?: () => number } | undefined} perf
 * @returns {number}
 */
export function nowMs(perf) {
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
export function safeMark(perf, name) {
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
export function safeMeasure(perf, name, startMark, endMark) {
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
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function structuredCloneSafe(value) {
  if (typeof globalThis.structuredClone === "function") {
    try {
      return globalThis.structuredClone(value);
    } catch {
      // Fallback for values containing functions or non-cloneable internals.
    }
  }
  return JSON.parse(JSON.stringify(value));
}
