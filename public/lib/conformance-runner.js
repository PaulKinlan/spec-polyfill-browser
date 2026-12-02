// Structured 15-assertion conformance runner across WebMCP, <web-island>, and Connection-Allowlist.
import { SPEC_PROPOSALS, nowMs, safeMark, safeMeasure } from "./spec-metadata.js";
import { SchemaValidationError, installModelContextPolyfill } from "./model-context.js";
import {
  defineWebIslandElement,
  parseCapabilityAllowlist,
  verifyFrameContractMessage
} from "./web-island.js";
import {
  createEgressGuard,
  evaluateEgressRequest,
  parseConnectionAllowlistHeader,
  parseCspConnectSrc
} from "./egress-guard.js";

/**
 * Runs structured conformance assertions across all 3 emerging specs and captures
 * `performance.now()` + `PerformanceObserver` marks and measures.
 * @param {Record<string, any>} [runtimeEnv]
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
      observer = new PerfObserverCtor((/** @type {any} */ list) => {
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
  const nativePassedAssertions = suites.reduce((acc, s) => acc + s.nativePassedCount, 0);
  const polyfillPassedAssertions = suites.reduce((acc, s) => acc + s.polyfillPassedCount, 0);
  const failedAssertions = totalAssertions - passedAssertions;
  const overheadMs = Number((totalMeasureMs ?? Math.max(0, suiteEnd - suiteStart)).toFixed(3));

  const marks = deduplicateEntries(observedEntries.filter((e) => e.entryType === "mark"));
  const measures = deduplicateEntries(observedEntries.filter((e) => e.entryType === "measure"));

  return {
    suites,
    totalAssertions,
    passedAssertions,
    nativePassedAssertions,
    polyfillPassedAssertions,
    failedAssertions,
    overheadMs,
    marks,
    measures,
    timestamp: new Date().toISOString()
  };
}

/**
 * @param {Array<{ passed: boolean, mode: string }>} assertions
 */
function countModePasses(assertions) {
  let nativePassedCount = 0;
  let polyfillPassedCount = 0;
  for (const a of assertions) {
    if (!a.passed) continue;
    if (a.mode === "native" || a.mode === "native+polyfill") {
      nativePassedCount += 1;
    }
    if (a.mode === "polyfill" || a.mode === "native+polyfill") {
      polyfillPassedCount += 1;
    }
  }
  return { nativePassedCount, polyfillPassedCount };
}

/**
 * @param {Array<{ entryType: string, name: string, startTime: number, duration: number }>} entries
 */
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

/**
 * @param {any} targetNav
 * @param {any} perf
 */
async function runModelContextSuite(targetNav, perf) {
  const meta = SPEC_PROPOSALS[0];
  const t0 = nowMs(perf);
  safeMark(perf, "spec:navigator-modelcontext:start");

  const hasNative = Boolean(
    targetNav?.modelContext &&
      typeof targetNav.modelContext.registerTool === "function" &&
      !targetNav.modelContext.isPolyfill
  );
  const sandboxNav = {};
  const installed = installModelContextPolyfill(sandboxNav, { performance: perf });
  const registry = installed.api;

  const assertions = [];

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
      execute: async (/** @type {any} */ { query, limit = 5 }) => {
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
    actual: `${listed.length} tool(s): ${listed.map((/** @type {any} */ t) => t.name).join(", ")}`,
    passed: regPassed,
    mode: "polyfill",
    durationMs: Number((nowMs(perf) - tReg0).toFixed(3)),
    detail: "Registered with AbortSignal lifecycle binding"
  });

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
  const { nativePassedCount, polyfillPassedCount } = countModePasses(assertions);

  return {
    id: meta.id,
    title: meta.title,
    shortLabel: meta.shortLabel,
    specUrl: meta.specUrl,
    essays: meta.essays,
    nativeSupport: /** @type {"native" | "partial" | "absent"} */ (hasNative ? "native" : "absent"),
    polyfillActive: true,
    executionMode: hasNative ? "native+polyfill" : "polyfill",
    durationMs,
    measureName: "spec:navigator-modelcontext",
    measureDurationMs: measureDurationMs !== null ? Number(measureDurationMs.toFixed(3)) : null,
    passedCount,
    nativePassedCount,
    polyfillPassedCount,
    totalCount: assertions.length,
    assertions
  };
}

/**
 * @param {Record<string, any>} runtimeEnv
 * @param {string} origin
 * @param {any} perf
 */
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
    CSSStyleSheet: runtimeEnv.CSSStyleSheet || (typeof globalThis.CSSStyleSheet !== "undefined" ? globalThis.CSSStyleSheet : undefined),
    location: { origin }
  });

  /** @type {any} */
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
    island = defResult.createInstance?.({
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
  const { nativePassedCount, polyfillPassedCount } = countModePasses(assertions);

  return {
    id: meta.id,
    title: meta.title,
    shortLabel: meta.shortLabel,
    specUrl: meta.specUrl,
    essays: meta.essays,
    nativeSupport: /** @type {"native" | "partial" | "absent"} */ (hasNativeCustomElements && hasNativeInternals ? "partial" : "absent"),
    polyfillActive: true,
    executionMode: hasNativeCustomElements ? "native+polyfill" : "polyfill",
    durationMs,
    measureName: "spec:web-island-element",
    measureDurationMs: measureDurationMs !== null ? Number(measureDurationMs.toFixed(3)) : null,
    passedCount,
    nativePassedCount,
    polyfillPassedCount,
    totalCount: assertions.length,
    assertions
  };
}

/**
 * @param {Record<string, any>} runtimeEnv
 * @param {string} origin
 * @param {any} perf
 */
async function runEgressGuardSuite(runtimeEnv, origin, perf) {
  const meta = SPEC_PROPOSALS[2];
  const t0 = nowMs(perf);
  safeMark(perf, "spec:declarative-egress-guard:start");

  const hasReportingObserver = typeof (runtimeEnv.ReportingObserver || /** @type {any} */ (globalThis).ReportingObserver) === "function";
  const nativeProbeEnforced = Boolean(runtimeEnv.probeResult?.nativeEnforced);

  const assertions = [];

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

  /** @type {any[]} */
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
  const { nativePassedCount, polyfillPassedCount } = countModePasses(assertions);

  return {
    id: meta.id,
    title: meta.title,
    shortLabel: meta.shortLabel,
    specUrl: meta.specUrl,
    essays: meta.essays,
    nativeSupport: /** @type {"native" | "partial" | "absent"} */ (nativeProbeEnforced ? "native" : hasReportingObserver ? "partial" : "absent"),
    polyfillActive: true,
    executionMode: nativeProbeEnforced ? "native+polyfill" : "polyfill",
    durationMs,
    measureName: "spec:declarative-egress-guard",
    measureDurationMs: measureDurationMs !== null ? Number(measureDurationMs.toFixed(3)) : null,
    passedCount,
    nativePassedCount,
    polyfillPassedCount,
    totalCount: assertions.length,
    assertions
  };
}
