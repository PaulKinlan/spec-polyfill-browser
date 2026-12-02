import {
  SPEC_PROPOSALS,
  createEgressGuard,
  createModelContextPolyfill,
  defineWebIslandElement,
  installModelContextPolyfill,
  runSpecConformanceSuite
} from "/lib/spec-polyfills.js";
import { highlightElement } from "/lib/syntax-highlight.js";

/**
 * @typedef {import("/lib/spec-polyfills.js").ConformanceRunSummary} ConformanceRunSummary
 * @typedef {import("/lib/spec-polyfills.js").ModelContextLike} ModelContextLike
 */

/**
 * Detect embed mode (`?embed=1` or cross-origin framed) and publish rAF-throttled height updates.
 */
function initEmbedBridge() {
  const params = new URLSearchParams(window.location.search);
  const isEmbed = params.get("embed") === "1" || window.self !== window.top;
  if (!isEmbed) return;

  document.documentElement.dataset.embed = "1";

  let rafId = 0;
  let lastHeight = 0;

  function emitHeight() {
    rafId = 0;
    const height = Math.ceil(document.documentElement.scrollHeight);
    if (height > 0 && Math.abs(height - lastHeight) > 1) {
      lastHeight = height;
      window.parent.postMessage({ type: "aifocus:lab-height", height }, "*");
    }
  }

  function scheduleEmit() {
    if (rafId !== 0) return;
    rafId = window.requestAnimationFrame(emitHeight);
  }

  if (typeof ResizeObserver === "function") {
    const ro = new ResizeObserver(scheduleEmit);
    ro.observe(document.documentElement);
    if (document.body) {
      ro.observe(document.body);
    }
  }
  window.addEventListener("load", scheduleEmit);
  window.addEventListener("resize", scheduleEmit);
  document.addEventListener("toggle", scheduleEmit, true);
  scheduleEmit();
}

initEmbedBridge();

/**
 * @param {string} id
 * @returns {HTMLElement | null}
 */
function byId(id) {
  return document.getElementById(id);
}

/**
 * @param {string} id
 * @returns {HTMLInputElement | null}
 */
function inputById(id) {
  const node = document.getElementById(id);
  return node instanceof HTMLInputElement ? node : null;
}

/**
 * @returns {ModelContextLike | null}
 */
function getModelContext() {
  const nav = /** @type {Navigator & { modelContext?: ModelContextLike }} */ (navigator);
  return nav.modelContext ?? null;
}

/**
 * Pure DOM element constructor using createElement and textContent.
 * @param {string} tag
 * @param {Record<string, string>} [attrs]
 * @param {Array<Node | string>} [children]
 * @returns {HTMLElement}
 */
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "className") {
      node.className = v;
    } else if (k === "textContent") {
      node.textContent = v;
    } else {
      node.setAttribute(k, v);
    }
  }
  for (const child of children) {
    node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

/**
 * @type {{
 *   lastConformance: ConformanceRunSummary | null,
 *   lastProbePayload: Record<string, any> | null,
 *   lastHeadersTrace: Record<string, any>,
 *   lastToolExecution: Record<string, any> | null,
 *   lastEgressEvaluation: Record<string, any> | null,
 *   lastBenchmark: Record<string, any> | null,
 *   activeAbortController: AbortController | null,
 *   activeToolName: string | null,
 *   modelContextInstall: { mode: "native" | "polyfill", installed: boolean, api: ModelContextLike } | null,
 *   perfHistory: Array<{ entryType: string, name: string, startTime: number, duration: number }>
 * }}
 */
const state = {
  lastConformance: null,
  lastProbePayload: null,
  lastHeadersTrace: {},
  lastToolExecution: null,
  lastEgressEvaluation: null,
  lastBenchmark: null,
  activeAbortController: null,
  activeToolName: null,
  modelContextInstall: null,
  perfHistory: []
};

// Install custom element + navigator.modelContext polyfill on load.
const islandDef = defineWebIslandElement(/** @type {any} */ (window));
state.modelContextInstall = installModelContextPolyfill(navigator, { performance });

// Observe marks and measures globally for the PerformanceObserver Wire pane.
if (typeof PerformanceObserver === "function") {
  try {
    const globalPerfObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        state.perfHistory.push({
          entryType: entry.entryType,
          name: entry.name,
          startTime: Number(entry.startTime.toFixed(3)),
          duration: Number(entry.duration.toFixed(3))
        });
      }
      if (state.perfHistory.length > 80) {
        state.perfHistory.splice(0, state.perfHistory.length - 80);
      }
      renderPerfWire();
    });
    globalPerfObserver.observe({ entryTypes: ["mark", "measure"] });
  } catch {
    // Some embedded contexts restrict PerformanceObserver entry types.
  }
}

/**
 * @returns {any}
 */
function getLiveIsland() {
  return document.getElementById("live-island");
}

/**
 * @param {string} [toolStatusText]
 */
function updateIslandReadout(toolStatusText) {
  const island = getLiveIsland();
  const form = document.getElementById("island-demo-form");
  const toolInput = inputById("tool-name-input");
  const toolName = toolInput?.value.trim() || "lookup_spec";

  const toolStatusEl = byId("readout-tool-status");
  if (toolStatusText !== undefined && toolStatusEl) {
    toolStatusEl.textContent = toolStatusText;
  }

  const capGateEl = byId("readout-cap-gate");
  const internalsEl = byId("readout-internals-valid");
  if (island && typeof island.getInternalsSnapshot === "function") {
    const snap = island.getInternalsSnapshot();
    const capAllowed = island.allows(`tool:${toolName}`);
    if (capGateEl) {
      capGateEl.textContent =
        `tool:${toolName} -> ${capAllowed ? "ALLOWED by <web-island>" : "DENIED (missing from capabilities attribute)"}`;
    }
    if (internalsEl) {
      internalsEl.textContent =
        `valid=${snap.validityValid}, role=${snap.role}, nativeInternals=${snap.hasNativeInternals}, iframe=${Boolean(snap.iframeMounted)}, adoptedStyleSheets=${Boolean(snap.adoptedStyleSheetsActive)}${snap.validationMessage ? ` (${snap.validationMessage})` : ""}`;
    }
  }

  const formDataEl = byId("readout-form-data");
  if (form instanceof HTMLFormElement && formDataEl) {
    const fd = new FormData(form);
    const val = fd.get("island_contract");
    formDataEl.textContent =
      val !== null ? String(val) : "(no value — custom element form association inactive)";
  }
}

/**
 * @param {ConformanceRunSummary} result
 */
function renderSuitesMatrix(result) {
  const container = byId("suites-container");
  if (!container) return;
  const cards = [];

  for (const suite of result.suites) {
    const nativeBadgeClass =
      suite.nativeSupport === "native"
        ? "badge badge-ok"
        : suite.nativeSupport === "partial"
          ? "badge badge-warn"
          : "badge badge-danger";

    const polyBadgeClass =
      suite.polyfillPassedCount > 0 ? "badge badge-accent" : "badge";

    const badgeRow = el("div", { className: "badge-row" }, [
      el("span", {
        className: nativeBadgeClass,
        textContent: `Native: ${suite.nativeSupport} (${suite.nativePassedCount}/${suite.totalCount})`
      }),
      el("span", {
        className: polyBadgeClass,
        textContent: `Polyfill: ${suite.polyfillPassedCount}/${suite.totalCount}`
      })
    ]);

    const assertionItems = suite.assertions.map((a) => {
      const statusBadge = el("span", {
        className: a.passed ? "badge badge-ok" : "badge badge-danger",
        textContent: a.passed ? `PASS (${a.mode})` : `FAIL (${a.mode})`
      });
      return el("li", { className: "assertion-item" }, [
        el("div", { className: "assertion-head" }, [
          el("span", { textContent: a.label }),
          statusBadge
        ]),
        el("div", {
          className: "assertion-detail",
          textContent: `${a.id}: ${a.actual}`
        })
      ]);
    });

    const specMeta = SPEC_PROPOSALS.find((s) => s.id === suite.id);
    const footer = el("div", { className: "suite-footer" }, [
      el("span", { textContent: `${suite.measureName}: ${suite.durationMs} ms` }),
      el("a", {
        href: suite.specUrl,
        target: "_blank",
        rel: "noopener noreferrer",
        textContent: "Primary Spec"
      })
    ]);

    cards.push(
      el("article", { className: "suite-card" }, [
        el("div", {}, [
          el("h3", { textContent: suite.title }),
          el("div", { className: "suite-surface", textContent: specMeta ? specMeta.surface : suite.id })
        ]),
        badgeRow,
        el("ul", { className: "assertion-list" }, assertionItems),
        footer
      ])
    );
  }

  container.replaceChildren(...cards);
  const nativePassEl = byId("metric-native-pass");
  if (nativePassEl) {
    nativePassEl.textContent = `${result.nativePassedAssertions} / ${result.totalAssertions}`;
  }
  const polyfillPassEl = byId("metric-polyfill-pass");
  if (polyfillPassEl) {
    polyfillPassEl.textContent = `${result.polyfillPassedAssertions} / ${result.totalAssertions}`;
  }
  const overheadEl = byId("metric-overhead");
  if (overheadEl) {
    overheadEl.textContent = `${result.overheadMs} ms`;
  }
  const tsEl = byId("suite-timestamp");
  if (tsEl) {
    tsEl.textContent = `Last run: ${result.timestamp} (${result.suites.length} specs, island define mode: ${islandDef.mode})`;
  }
}

function renderConformanceWire() {
  const pre = byId("wire-conformance");
  if (!pre) return;
  const mc = getModelContext();
  const payload = {
    modelContextInstall: {
      mode: state.modelContextInstall?.mode || "unknown",
      installed: Boolean(state.modelContextInstall?.installed),
      registeredTools: typeof mc?.listTools === "function" ? mc.listTools() : []
    },
    lastToolExecution: state.lastToolExecution,
    lastEgressEvaluation: state.lastEgressEvaluation,
    conformanceSummary: state.lastConformance
      ? {
          totalAssertions: state.lastConformance.totalAssertions,
          passedAssertions: state.lastConformance.passedAssertions,
          nativePassedAssertions: state.lastConformance.nativePassedAssertions,
          polyfillPassedAssertions: state.lastConformance.polyfillPassedAssertions,
          overheadMs: state.lastConformance.overheadMs,
          suites: state.lastConformance.suites.map((s) => ({
            id: s.id,
            nativeSupport: s.nativeSupport,
            executionMode: s.executionMode,
            durationMs: s.durationMs,
            passedCount: s.passedCount,
            nativePassedCount: s.nativePassedCount,
            polyfillPassedCount: s.polyfillPassedCount,
            totalCount: s.totalCount
          }))
        }
      : null
  };
  highlightElement(pre, JSON.stringify(payload, null, 2), "json");
}

function renderHeadersWire() {
  const pre = byId("wire-headers");
  if (!pre) return;
  highlightElement(
    pre,
    JSON.stringify(
      {
        endpoints: state.lastHeadersTrace,
        liveConnectionAllowlistProbeIframe: state.lastProbePayload
      },
      null,
      2
    ),
    "json"
  );
}

function renderPerfWire() {
  const pre = byId("wire-perf");
  if (!pre) return;
  highlightElement(
    pre,
    JSON.stringify(
      {
        latestBenchmark: state.lastBenchmark,
        conformanceMarks: state.lastConformance?.marks || [],
        conformanceMeasures: state.lastConformance?.measures || [],
        observedBuffer: state.perfHistory
      },
      null,
      2
    ),
    "json"
  );
}

async function inspectWorkerHeaders() {
  const endpoints = ["/api/specs", "/probe/connection-allowlist", "/api/egress-report"];
  /** @type {Record<string, any>} */
  const trace = {};
  for (const path of endpoints) {
    try {
      const res = await fetch(path, { cache: "no-store" });
      /** @type {Record<string, string>} */
      const interestingHeaders = {};
      for (const name of [
        "content-type",
        "connection-allowlist",
        "reporting-endpoints",
        "content-security-policy",
        "x-content-type-options",
        "cache-control"
      ]) {
        const val = res.headers.get(name);
        if (val !== null) {
          interestingHeaders[name] = val;
        }
      }
      trace[path] = {
        status: res.status,
        headers: interestingHeaders
      };
    } catch (err) {
      trace[path] = {
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }
  state.lastHeadersTrace = trace;
  renderHeadersWire();
}

async function runFullSuite() {
  const result = await runSpecConformanceSuite({
    navigator,
    window,
    document,
    customElements: window.customElements,
    HTMLElement: window.HTMLElement,
    CSSStyleSheet: window.CSSStyleSheet,
    performance,
    PerformanceObserver: window.PerformanceObserver,
    ReportingObserver: /** @type {any} */ (window).ReportingObserver,
    origin: window.location.origin,
    probeResult: state.lastProbePayload || undefined
  });
  state.lastConformance = result;
  renderSuitesMatrix(result);
  renderConformanceWire();
  renderPerfWire();
  return result;
}

function registerSandboxTool() {
  const toolName = inputById("tool-name-input")?.value.trim() || "lookup_spec";
  const capsRaw = inputById("island-caps-input")?.value.trim() || "";
  const mc = getModelContext();
  if (!mc) return;

  const island = getLiveIsland();
  if (island) {
    island.setAttribute("capabilities", capsRaw);
  }

  if (state.activeAbortController) {
    state.activeAbortController.abort();
  }
  const controller = new AbortController();
  state.activeAbortController = controller;
  state.activeToolName = toolName;

  if (typeof mc.hasTool === "function" && mc.hasTool(toolName)) {
    mc.unregisterTool(toolName);
  }

  mc.registerTool(
    {
      name: toolName,
      description: `Query matching spec proposal metadata via <web-island> capability tool:${toolName}.`,
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", minLength: 2 }
        },
        required: ["query"],
        additionalProperties: false
      },
      execute: async (input) => {
        const query = String(input.query ?? "");
        const currentIsland = getLiveIsland();
        const permitted = currentIsland ? currentIsland.allows(`tool:${toolName}`) : false;
        const matches = SPEC_PROPOSALS.filter((spec) =>
          `${spec.id} ${spec.title} ${spec.surface}`.toLowerCase().includes(query.toLowerCase())
        ).map((spec) => ({ id: spec.id, title: spec.title, specUrl: spec.specUrl }));

        return {
          toolName,
          query,
          islandCapabilityGranted: permitted,
          matches,
          frameContract: currentIsland ? currentIsland.toFrameContract(window.location.origin) : null
        };
      }
    },
    { signal: controller.signal }
  );

  updateIslandReadout(`Registered "${toolName}" with AbortSignal (${mc.listTools().length} active)`);
  renderConformanceWire();
}

async function executeSandboxTool(forceInvalid = false) {
  const mc = getModelContext();
  if (!mc) return;
  const toolName = state.activeToolName || inputById("tool-name-input")?.value.trim() || "lookup_spec";
  if (!mc.hasTool(toolName)) {
    registerSandboxTool();
  }

  const query = inputById("tool-query-input")?.value.trim() || "webmcp";
  const inputPayload = forceInvalid ? { query: "x", unexpectedKey: 123 } : { query };

  try {
    const res = await mc.executeTool(toolName, inputPayload);
    state.lastToolExecution = {
      status: "ok",
      toolName,
      input: inputPayload,
      durationMs: Number(res.durationMs.toFixed(3)),
      output: res.output
    };
    updateIslandReadout(`Executed "${toolName}" in ${res.durationMs.toFixed(3)} ms`);
  } catch (err) {
    state.lastToolExecution = {
      status: "rejected",
      toolName,
      input: inputPayload,
      errorName: err instanceof Error ? err.name : "Error",
      errorMessage: err instanceof Error ? err.message : String(err)
    };
    updateIslandReadout(`Rejected invalid call: ${state.lastToolExecution.errorMessage}`);
  }

  renderConformanceWire();
  renderPerfWire();
}

function abortSandboxTool() {
  if (state.activeAbortController) {
    state.activeAbortController.abort();
    state.activeAbortController = null;
  }
  const mc = getModelContext();
  const activeCount = mc?.listTools().length || 0;
  updateIslandReadout(`AbortController.abort() ran (${activeCount} tools active)`);
  renderConformanceWire();
}

function evaluateInteractiveEgress() {
  const headerValue = inputById("egress-header-input")?.value || "";
  const targetUrl = inputById("egress-url-input")?.value.trim() || "";

  const guard = createEgressGuard({
    headerValue,
    responseOrigin: window.location.origin,
    enforce: true
  });

  const decision = guard.evaluate(targetUrl);
  state.lastEgressEvaluation = {
    headerValue,
    targetUrl,
    parsedPolicy: guard.policy,
    decision,
    violations: guard.violations
  };

  const banner = byId("egress-decision-banner");
  if (banner) {
    banner.className = decision.allowed ? "decision-banner allowed" : "decision-banner blocked";
    banner.textContent = `${decision.allowed ? "ALLOWED" : "BLOCKED"} — ${decision.reason}`;
  }

  renderConformanceWire();
}

async function runTimingBenchmark() {
  const iterations = 25;
  performance.mark("bench:start");

  const tSetup0 = performance.now();
  performance.mark("bench:setup:start");
  const ctx = createModelContextPolyfill({ performance });
  ctx.registerTool({
    name: "bench_echo",
    description: "Benchmark schema validation and dispatch.",
    inputSchema: {
      type: "object",
      properties: { n: { type: "integer", minimum: 0 } },
      required: ["n"]
    },
    execute: (input) => ({ n: input.n })
  });
  performance.mark("bench:setup:end");
  performance.measure("bench:polyfill-setup", "bench:setup:start", "bench:setup:end");
  const setupMs = Number((performance.now() - tSetup0).toFixed(3));

  const tDispatch0 = performance.now();
  performance.mark("bench:dispatch:start");
  for (let i = 0; i < iterations; i += 1) {
    await ctx.executeTool("bench_echo", { n: i });
  }
  performance.mark("bench:dispatch:end");
  performance.measure("bench:25x-schema-dispatch", "bench:dispatch:start", "bench:dispatch:end");
  const dispatchTotalMs = Number((performance.now() - tDispatch0).toFixed(3));

  const tGuard0 = performance.now();
  performance.mark("bench:egress:start");
  const guard = createEgressGuard({
    headerValue: '(response-origin "https://api.example.com/*")',
    responseOrigin: window.location.origin
  });
  for (let i = 0; i < iterations; i += 1) {
    guard.evaluate("https://api.example.com/v1/items");
    guard.evaluate("https://blocked.invalid/collect");
  }
  performance.mark("bench:egress:end");
  performance.measure("bench:50x-egress-eval", "bench:egress:start", "bench:egress:end");
  const egressTotalMs = Number((performance.now() - tGuard0).toFixed(3));

  performance.mark("bench:end");
  performance.measure("bench:total", "bench:start", "bench:end");

  state.lastBenchmark = {
    iterations,
    setupMs,
    dispatchTotalMs,
    avgDispatchMs: Number((dispatchTotalMs / iterations).toFixed(4)),
    egressEval50xMs: egressTotalMs,
    avgEgressEvalMs: Number((egressTotalMs / (iterations * 2)).toFixed(4)),
    timestamp: new Date().toISOString()
  };

  // Open the PerformanceObserver Wire pane so the user sees the marks immediately.
  const perfDetails = document.querySelectorAll(".wire-accordion details")[2];
  if (perfDetails instanceof HTMLDetailsElement) {
    perfDetails.open = true;
  }
  renderPerfWire();
}

function reloadProbeFrame() {
  const frame = document.getElementById("allowlist-probe-frame");
  const probeMetric = byId("metric-probe");
  if (probeMetric) {
    probeMetric.textContent = "Probing…";
  }
  if (frame instanceof HTMLIFrameElement) {
    frame.src = `/probe/connection-allowlist?ts=${Date.now()}`;
  }
}

window.addEventListener("message", (event) => {
  if (event.origin !== window.location.origin) return;
  if (!event.data || event.data.type !== "connection-allowlist-probe") return;

  state.lastProbePayload = event.data;
  const probeMetric = byId("metric-probe");
  if (probeMetric) {
    probeMetric.textContent = event.data.nativeEnforced
      ? "Native Enforced"
      : "Header Ignored (Polyfill Needed)";
  }
  renderHeadersWire();
  runFullSuite();
});

// Wire up interactive controls.
byId("btn-run-suite")?.addEventListener("click", () => {
  reloadProbeFrame();
  inspectWorkerHeaders();
  runFullSuite();
});

byId("btn-quick-register-exec")?.addEventListener("click", async () => {
  registerSandboxTool();
  await executeSandboxTool(false);
  byId("island-demo-form")?.scrollIntoView({ behavior: "smooth", block: "center" });
});

byId("btn-benchmark-marks")?.addEventListener("click", () => {
  runTimingBenchmark();
});

byId("btn-register-tool")?.addEventListener("click", () => {
  registerSandboxTool();
});

byId("btn-execute-tool")?.addEventListener("click", () => {
  executeSandboxTool(false);
});

byId("btn-execute-invalid")?.addEventListener("click", () => {
  executeSandboxTool(true);
});

byId("btn-abort-tool")?.addEventListener("click", () => {
  abortSandboxTool();
});

inputById("island-caps-input")?.addEventListener("input", (e) => {
  const island = getLiveIsland();
  const target = e.target;
  if (island && target instanceof HTMLInputElement) {
    island.setAttribute("capabilities", target.value);
    updateIslandReadout();
  }
});

byId("btn-eval-egress")?.addEventListener("click", () => {
  evaluateInteractiveEgress();
});

byId("btn-preset-empty")?.addEventListener("click", () => {
  const input = inputById("egress-header-input");
  if (input) input.value = "()";
  evaluateInteractiveEgress();
});

byId("btn-preset-malformed")?.addEventListener("click", () => {
  const input = inputById("egress-header-input");
  if (input) input.value = '(response-origin "https://unclosed';
  evaluateInteractiveEgress();
});

byId("btn-preset-origin")?.addEventListener("click", () => {
  const input = inputById("egress-header-input");
  if (input) input.value = '(response-origin "https://api.example.com/*"); report-to=allowlist';
  evaluateInteractiveEgress();
});

async function runPrefetchBypassProbe() {
  const out = byId("cannot-fake-output");
  if (!out) return;
  const nonce = `pf-${Date.now().toString(36)}`;
  const canaryUrl = `/api/prefetch-canary?nonce=${encodeURIComponent(nonce)}`;

  // 1. JS guardedFetch with fail-closed Connection-Allowlist: () blocks fetch() calls.
  const guard = createEgressGuard({
    headerValue: "()",
    responseOrigin: window.location.origin,
    enforce: true
  });
  let jsBlockedFetch = false;
  try {
    await guard.guardedFetch(canaryUrl);
  } catch (err) {
    jsBlockedFetch = err instanceof TypeError;
  }

  // 2. Declarative <link rel="prefetch"> bypasses JS fetch wrappers completely.
  const link = document.createElement("link");
  link.rel = "prefetch";
  link.href = canaryUrl;
  document.head.appendChild(link);

  out.className = "decision-banner";
  out.textContent = "Injected <link rel=\"prefetch\"> while JS guardedFetch(Connection-Allowlist: ()) is active; checking network delivery...";

  await new Promise((r) => setTimeout(r, 250));

  let workerObserved = false;
  try {
    const res = await fetch(`/api/prefetch-canary?check=${encodeURIComponent(nonce)}`, { cache: "no-store" });
    const data = await res.json();
    workerObserved = Boolean(data.observedByWorker);
  } catch {
    workerObserved = false;
  }
  link.remove();

  const perfHit =
    typeof performance.getEntriesByType === "function" &&
    performance.getEntriesByType("resource").some((e) => e.name.includes(nonce));

  const bypassed = workerObserved || perfHit;
  out.className = bypassed ? "decision-banner blocked" : "decision-banner allowed";
  out.textContent = bypassed
    ? `ENGINE GAP CONFIRMED — JS guardedFetch blocked=${jsBlockedFetch}, but <link rel="prefetch"> bypassed JS (workerObserved=${workerObserved}, resourceTiming=${perfHit}). Only native HTTP Connection-Allowlist blocks pre-connection hints.`
    : `Prefetch not observed within 250ms (browser may defer prefetch in background/Data-Saver mode); JS guardedFetch blocked=${jsBlockedFetch}, zero fetch() hooks fired for <link rel="prefetch">.`;
}

function runShadowBoundaryProbe() {
  const out = byId("cannot-fake-output");
  if (!out) return;
  const host = document.createElement("div");
  const shadow = host.attachShadow({ mode: "open" });
  const slot = document.createElement("slot");
  shadow.appendChild(slot);
  const canReadHostTitleFromSameRealm = document.title.length > 0;
  const liveIsland = getLiveIsland();
  const snap = liveIsland && typeof liveIsland.getInternalsSnapshot === "function"
    ? liveIsland.getInternalsSnapshot()
    : null;

  out.className = "decision-banner blocked";
  out.textContent =
    `BOUNDARY CHECK — Plain Shadow DOM shares the top-level JS realm (document.title readable=${canReadHostTitleFromSameRealm}). <web-island> mounts an opaque sandbox="allow-scripts" <iframe> (iframeMounted=${Boolean(snap?.iframeMounted)}, adoptedStyleSheets=${Boolean(snap?.adoptedStyleSheetsActive)}) so frame script receives SecurityError on window.parent.document.`;
}

byId("btn-probe-prefetch")?.addEventListener("click", () => {
  runPrefetchBypassProbe();
});

byId("btn-probe-shadow-boundary")?.addEventListener("click", () => {
  runShadowBoundaryProbe();
});

byId("btn-reload-probe")?.addEventListener("click", () => {
  reloadProbeFrame();
  inspectWorkerHeaders();
});

// Highlight static developer setup snippets using CSP-safe DOM nodes.
for (const codeEl of document.querySelectorAll(".dev-blueprint pre.code-view code")) {
  if (codeEl instanceof HTMLElement) {
    highlightElement(codeEl);
  }
}

// Initial boot sequence (listener attached above before probe iframe navigates).
updateIslandReadout("Ready to register");
evaluateInteractiveEgress();
inspectWorkerHeaders();
reloadProbeFrame();
runFullSuite();
