import {
  SPEC_PROPOSALS,
  createEgressGuard,
  defineWebIslandElement,
  installModelContextPolyfill,
  runSpecConformanceSuite
} from "/lib/spec-polyfills.js";
import { highlightElement } from "/lib/syntax-highlight.js";

/**
 * Pure DOM element constructor using createElement and textContent.
 * @param {string} tag
 * @param {Record<string, string>} [attrs]
 * @param {Array<Node | string>} [children]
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
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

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
const islandDef = defineWebIslandElement(window);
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

function getLiveIsland() {
  return document.getElementById("live-island");
}

function updateIslandReadout(toolStatusText) {
  const island = getLiveIsland();
  const form = document.getElementById("island-demo-form");
  const toolName = document.getElementById("tool-name-input").value.trim() || "lookup_spec";

  if (toolStatusText !== undefined) {
    document.getElementById("readout-tool-status").textContent = toolStatusText;
  }

  if (island && typeof island.getInternalsSnapshot === "function") {
    const snap = island.getInternalsSnapshot();
    const capAllowed = island.allows(`tool:${toolName}`);
    document.getElementById("readout-cap-gate").textContent =
      `tool:${toolName} -> ${capAllowed ? "ALLOWED by <web-island>" : "DENIED (missing from capabilities attribute)"}`;
    document.getElementById("readout-internals-valid").textContent =
      `valid=${snap.validityValid}, role=${snap.role}, nativeInternals=${snap.hasNativeInternals}${snap.validationMessage ? ` (${snap.validationMessage})` : ""}`;
  }

  if (form) {
    const fd = new FormData(form);
    const val = fd.get("island_contract");
    document.getElementById("readout-form-data").textContent =
      val !== null ? String(val) : "(no value — custom element form association inactive)";
  }
}

function renderSuitesMatrix(result) {
  const container = document.getElementById("suites-container");
  const cards = [];

  for (const suite of result.suites) {
    const nativeBadgeClass =
      suite.nativeSupport === "native"
        ? "badge badge-ok"
        : suite.nativeSupport === "partial"
          ? "badge badge-warn"
          : "badge badge-danger";

    const passBadgeClass =
      suite.passedCount === suite.totalCount ? "badge badge-ok" : "badge badge-danger";

    const badgeRow = el("div", { className: "badge-row" }, [
      el("span", { className: nativeBadgeClass, textContent: `Native: ${suite.nativeSupport}` }),
      el("span", {
        className: "badge badge-accent",
        textContent: suite.polyfillActive ? "Polyfill: active" : "Polyfill: off"
      }),
      el("span", {
        className: passBadgeClass,
        textContent: `${suite.passedCount}/${suite.totalCount} passed`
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
  document.getElementById("metric-specs").textContent = String(result.suites.length);
  document.getElementById("metric-assertions").textContent =
    `${result.passedAssertions} / ${result.totalAssertions}`;
  document.getElementById("metric-overhead").textContent = `${result.overheadMs} ms`;
  document.getElementById("suite-timestamp").textContent =
    `Last run: ${result.timestamp} (island define mode: ${islandDef.mode})`;
}

function renderConformanceWire() {
  const pre = document.getElementById("wire-conformance");
  const payload = {
    modelContextInstall: {
      mode: state.modelContextInstall?.mode || "unknown",
      installed: Boolean(state.modelContextInstall?.installed),
      registeredTools: typeof navigator.modelContext?.listTools === "function"
        ? navigator.modelContext.listTools()
        : []
    },
    lastToolExecution: state.lastToolExecution,
    lastEgressEvaluation: state.lastEgressEvaluation,
    conformanceSummary: state.lastConformance
      ? {
          totalAssertions: state.lastConformance.totalAssertions,
          passedAssertions: state.lastConformance.passedAssertions,
          overheadMs: state.lastConformance.overheadMs,
          suites: state.lastConformance.suites.map((s) => ({
            id: s.id,
            nativeSupport: s.nativeSupport,
            executionMode: s.executionMode,
            durationMs: s.durationMs,
            passedCount: s.passedCount,
            totalCount: s.totalCount
          }))
        }
      : null
  };
  highlightElement(pre, JSON.stringify(payload, null, 2), "json");
}

function renderHeadersWire() {
  const pre = document.getElementById("wire-headers");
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
  const pre = document.getElementById("wire-perf");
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
  const endpoints = ["/api/specs", "/probe/connection-allowlist"];
  const trace = {};
  for (const path of endpoints) {
    try {
      const res = await fetch(path, { cache: "no-store" });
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
    performance,
    PerformanceObserver: window.PerformanceObserver,
    ReportingObserver: window.ReportingObserver,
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
  const toolName = document.getElementById("tool-name-input").value.trim() || "lookup_spec";
  const capsRaw = document.getElementById("island-caps-input").value.trim();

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

  if (typeof navigator.modelContext?.hasTool === "function" && navigator.modelContext.hasTool(toolName)) {
    navigator.modelContext.unregisterTool(toolName);
  }

  navigator.modelContext.registerTool(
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
      execute: async ({ query }) => {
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

  updateIslandReadout(`Registered "${toolName}" with AbortSignal (${navigator.modelContext.listTools().length} active)`);
  renderConformanceWire();
}

async function executeSandboxTool(forceInvalid = false) {
  const toolName = state.activeToolName || document.getElementById("tool-name-input").value.trim() || "lookup_spec";
  if (!navigator.modelContext?.hasTool(toolName)) {
    registerSandboxTool();
  }

  const query = document.getElementById("tool-query-input").value.trim() || "webmcp";
  const inputPayload = forceInvalid ? { query: "x", unexpectedKey: 123 } : { query };

  try {
    const res = await navigator.modelContext.executeTool(toolName, inputPayload);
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
  const activeCount = navigator.modelContext?.listTools().length || 0;
  updateIslandReadout(`AbortController.abort() ran (${activeCount} tools active)`);
  renderConformanceWire();
}

function evaluateInteractiveEgress() {
  const headerValue = document.getElementById("egress-header-input").value;
  const targetUrl = document.getElementById("egress-url-input").value.trim();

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

  const banner = document.getElementById("egress-decision-banner");
  banner.className = decision.allowed ? "decision-banner allowed" : "decision-banner blocked";
  banner.textContent = `${decision.allowed ? "ALLOWED" : "BLOCKED"} — ${decision.reason}`;

  renderConformanceWire();
}

async function runTimingBenchmark() {
  const iterations = 25;
  performance.mark("bench:start");

  const tSetup0 = performance.now();
  performance.mark("bench:setup:start");
  const { createModelContextPolyfill } = await import("/lib/spec-polyfills.js");
  const ctx = createModelContextPolyfill({ performance });
  ctx.registerTool({
    name: "bench_echo",
    description: "Benchmark schema validation and dispatch.",
    inputSchema: {
      type: "object",
      properties: { n: { type: "integer", minimum: 0 } },
      required: ["n"]
    },
    execute: ({ n }) => ({ n })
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
  const perfDetails = document.querySelectorAll('.wire-accordion details')[2];
  if (perfDetails) {
    perfDetails.open = true;
  }
  renderPerfWire();
}

function reloadProbeFrame() {
  const frame = document.getElementById("allowlist-probe-frame");
  document.getElementById("metric-probe").textContent = "Probing…";
  frame.src = `/probe/connection-allowlist?ts=${Date.now()}`;
}

window.addEventListener("message", (event) => {
  if (event.origin !== window.location.origin) return;
  if (!event.data || event.data.type !== "connection-allowlist-probe") return;

  state.lastProbePayload = event.data;
  document.getElementById("metric-probe").textContent = event.data.nativeEnforced
    ? "Native Enforced"
    : "Header Ignored (Polyfill Needed)";
  renderHeadersWire();
  runFullSuite();
});

// Wire up interactive controls.
document.getElementById("btn-run-suite").addEventListener("click", () => {
  reloadProbeFrame();
  inspectWorkerHeaders();
  runFullSuite();
});

document.getElementById("btn-quick-register-exec").addEventListener("click", async () => {
  registerSandboxTool();
  await executeSandboxTool(false);
  document.getElementById("island-demo-form").scrollIntoView({ behavior: "smooth", block: "center" });
});

document.getElementById("btn-benchmark-marks").addEventListener("click", () => {
  runTimingBenchmark();
});

document.getElementById("btn-register-tool").addEventListener("click", () => {
  registerSandboxTool();
});

document.getElementById("btn-execute-tool").addEventListener("click", () => {
  executeSandboxTool(false);
});

document.getElementById("btn-execute-invalid").addEventListener("click", () => {
  executeSandboxTool(true);
});

document.getElementById("btn-abort-tool").addEventListener("click", () => {
  abortSandboxTool();
});

document.getElementById("island-caps-input").addEventListener("input", (e) => {
  const island = getLiveIsland();
  if (island) {
    island.setAttribute("capabilities", e.target.value);
    updateIslandReadout();
  }
});

document.getElementById("btn-eval-egress").addEventListener("click", () => {
  evaluateInteractiveEgress();
});

document.getElementById("btn-preset-empty").addEventListener("click", () => {
  document.getElementById("egress-header-input").value = "()";
  evaluateInteractiveEgress();
});

document.getElementById("btn-preset-malformed").addEventListener("click", () => {
  document.getElementById("egress-header-input").value = '(response-origin "https://unclosed';
  evaluateInteractiveEgress();
});

document.getElementById("btn-preset-origin").addEventListener("click", () => {
  document.getElementById("egress-header-input").value =
    '(response-origin "https://api.example.com/*"); report-to=allowlist';
  evaluateInteractiveEgress();
});

document.getElementById("btn-reload-probe").addEventListener("click", () => {
  reloadProbeFrame();
  inspectWorkerHeaders();
});

// Highlight static developer setup snippets using CSP-safe DOM nodes.
for (const codeEl of document.querySelectorAll(".dev-blueprint pre.code-view code")) {
  highlightElement(codeEl);
}

// Initial boot sequence (listener attached above before probe iframe navigates).
updateIslandReadout("Ready to register");
evaluateInteractiveEgress();
inspectWorkerHeaders();
reloadProbeFrame();
runFullSuite();
