import test from "node:test";
import assert from "node:assert/strict";

import {
  SPEC_PROPOSALS,
  SchemaValidationError,
  createEgressGuard,
  createHeadlessWebIsland,
  createModelContextPolyfill,
  defineWebIslandElement,
  evaluateEgressRequest,
  installModelContextPolyfill,
  parseCapabilityAllowlist,
  parseConnectionAllowlistHeader,
  parseCspConnectSrc,
  runSpecConformanceSuite,
  serializeFrameContract,
  validateJsonSchema,
  verifyFrameContractMessage
} from "../public/lib/spec-polyfills.js";

test("SPEC_PROPOSALS defines all 3 emerging Web + AI standards", () => {
  assert.equal(SPEC_PROPOSALS.length, 3);
  assert.deepEqual(
    SPEC_PROPOSALS.map((s) => s.id),
    ["navigator-modelcontext", "web-island-element", "declarative-egress-guard"]
  );
});

test("runSpecConformanceSuite passes all 15 assertions and captures PerformanceObserver marks/measures", async () => {
  const result = await runSpecConformanceSuite({
    origin: "https://spec-polyfill-browser.example"
  });

  assert.equal(result.suites.length, 3);
  assert.equal(result.totalAssertions, 15);
  assert.equal(result.passedAssertions, 15);
  assert.equal(result.nativePassedAssertions, 0);
  assert.equal(result.polyfillPassedAssertions, 15);
  assert.equal(result.failedAssertions, 0);
  assert.equal(typeof result.overheadMs, "number");
  assert.ok(result.overheadMs >= 0);

  for (const suite of result.suites) {
    assert.equal(suite.passedCount, suite.totalCount, `${suite.id} failed an assertion`);
    assert.ok(suite.measureName.startsWith("spec:"));
  }

  assert.ok(result.marks.length >= 6, "expected performance marks to be captured");
  assert.ok(result.measures.length >= 3, "expected performance measures to be captured");
});

test("installModelContextPolyfill respects native navigator.modelContext vs installs polyfill", async () => {
  const nativeInvoked = [];
  const nativeNavigator = {
    modelContext: {
      registerTool(def) {
        nativeInvoked.push(def.name);
        return { registered: true, aborted: false, name: def.name };
      }
    }
  };
  const nativeCheck = installModelContextPolyfill(nativeNavigator);
  assert.equal(nativeCheck.mode, "native");
  assert.equal(nativeCheck.installed, false);
  nativeCheck.api.registerTool({
    name: "native_tool",
    description: "Native test",
    execute: () => ({})
  });
  assert.deepEqual(nativeInvoked, ["native_tool"]);

  const bareNavigator = {};
  const polyCheck = installModelContextPolyfill(bareNavigator);
  assert.equal(polyCheck.mode, "polyfill");
  assert.equal(polyCheck.installed, true);
  assert.equal(bareNavigator.modelContext, polyCheck.api);
  assert.equal(bareNavigator.modelContext.isPolyfill, true);

  // Re-installing over an existing polyfill must still report polyfill (never native).
  const secondCheck = installModelContextPolyfill(bareNavigator);
  assert.equal(secondCheck.mode, "polyfill");
  assert.equal(secondCheck.installed, false);

  // Real browser boot order: installModelContextPolyfill(nav) followed by runSpecConformanceSuite({ navigator: nav })
  // must NOT misreport polyfill as nativeSupport="native".
  const bootSuite = await runSpecConformanceSuite({
    navigator: bareNavigator,
    origin: "https://spec-polyfill-browser.example"
  });
  assert.equal(bootSuite.suites[0].nativeSupport, "absent");
  assert.equal(bootSuite.suites[0].executionMode, "polyfill");
  assert.equal(bootSuite.suites[0].nativePassedCount, 0);
  assert.equal(bootSuite.suites[0].polyfillPassedCount, 5);
  assert.equal(bootSuite.nativePassedAssertions, 0);
  assert.equal(bootSuite.polyfillPassedAssertions, 15);
});

test("runSpecConformanceSuite reports native support when native surfaces and probe enforcement are present", async () => {
  const result = await runSpecConformanceSuite({
    navigator: {
      modelContext: {
        registerTool: () => ({ registered: true, aborted: false, name: "n" })
      }
    },
    ReportingObserver: function MockReportingObserver() {},
    probeResult: { nativeEnforced: true },
    origin: "https://native.example"
  });

  assert.equal(result.suites[0].nativeSupport, "native");
  assert.equal(result.suites[0].executionMode, "native+polyfill");
  assert.equal(result.suites[0].nativePassedCount, 1);
  assert.equal(result.suites[2].nativeSupport, "native");
  assert.equal(result.suites[2].nativePassedCount, 2);
  assert.equal(result.nativePassedAssertions, 3);
  assert.equal(result.passedAssertions, result.totalAssertions);
});

test("navigator.modelContext polyfill validates JSON Schema and enforces AbortSignal / provideContext / clearContext", async () => {
  const ctx = createModelContextPolyfill();
  let calls = 0;

  const acA = new AbortController();
  const acB = new AbortController();

  ctx.registerTool(
    {
      name: "search_notes",
      description: "Search notes by tag",
      inputSchema: {
        type: "object",
        properties: {
          tag: { type: "string", minLength: 2, maxLength: 32 },
          limit: { type: "integer", minimum: 1, maximum: 10 },
          tags: { type: "array", items: { type: "string" } }
        },
        required: ["tag"],
        additionalProperties: false
      },
      execute: async (input) => {
        calls += 1;
        return { ok: true, received: input };
      }
    },
    { signal: acA.signal }
  );

  ctx.registerTool(
    {
      name: "keep_tool",
      description: "Remains active when acA aborts",
      inputSchema: { type: "object", properties: {} },
      execute: () => ({ kept: true })
    },
    { signal: acB.signal }
  );

  // Already aborted signal should not register.
  const preAborted = new AbortController();
  preAborted.abort();
  const skipRes = ctx.registerTool(
    { name: "never_added", description: "Should skip", execute: () => null },
    { signal: preAborted.signal }
  );
  assert.equal(skipRes.registered, false);
  assert.equal(ctx.hasTool("never_added"), false);

  // Valid invocation
  const validRes = await ctx.executeTool("search_notes", { tag: "webmcp", limit: 4, tags: ["ai"] });
  assert.equal(validRes.output.ok, true);
  assert.equal(calls, 1);

  // Invalid invocations must reject before execute() runs
  await assert.rejects(
    () => ctx.executeTool("search_notes", { tag: "a" }),
    (err) => err instanceof SchemaValidationError && err.code === "INVALID_TOOL_INPUT"
  );
  await assert.rejects(
    () => ctx.executeTool("search_notes", { tag: "webmcp", extraField: true }),
    SchemaValidationError
  );
  await assert.rejects(
    () => ctx.executeTool("search_notes", { tag: "webmcp", limit: 1.5 }),
    SchemaValidationError
  );
  assert.equal(calls, 1, "execute() must not be called for invalid schema input");

  // Abort only acA
  acA.abort();
  assert.equal(ctx.hasTool("search_notes"), false);
  assert.equal(ctx.hasTool("keep_tool"), true);

  // provideContext replaces existing tools atomically
  ctx.provideContext({
    tools: [
      {
        name: "batch_tool",
        description: "Replaced via provideContext",
        execute: () => ({ batch: true })
      }
    ]
  });
  assert.deepEqual(ctx.listTools().map((t) => t.name), ["batch_tool"]);

  // Invalid batch in provideContext leaves existing context intact
  assert.throws(() =>
    ctx.provideContext({
      tools: [{ name: "bad tool name!", description: "Invalid", execute: () => null }]
    })
  );
  assert.deepEqual(ctx.listTools().map((t) => t.name), ["batch_tool"]);

  ctx.clearContext();
  assert.equal(ctx.listTools().length, 0);
});

test("validateJsonSchema handles nested arrays, enums, patterns, and numeric bounds", () => {
  const schema = {
    type: "object",
    properties: {
      mode: { type: "string", enum: ["strict", "report-only"] },
      pattern: { type: "string", pattern: "^https://" },
      ports: { type: "array", minItems: 1, items: { type: "integer", minimum: 1, maximum: 65535 } }
    },
    required: ["mode"]
  };

  assert.equal(validateJsonSchema({ mode: "strict", pattern: "https://aifoc.us", ports: [443] }, schema).valid, true);
  const bad = validateJsonSchema({ mode: "loose", pattern: "http://insecure", ports: [0] }, schema);
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.length >= 3);
});

test("<web-island> capability parsing, ElementInternals state, and cross-frame verification", () => {
  const parsed = parseCapabilityAllowlist("theme resize tool:search");
  assert.equal(parsed.valid, true);
  assert.equal(parsed.allows("theme"), true);
  assert.equal(parsed.allows("tool:search"), true);
  assert.equal(parsed.allows("tool:delete"), false);

  const wildcard = parseCapabilityAllowlist("tool:*");
  assert.equal(wildcard.allows("tool:anything"), true);

  const invalid = parseCapabilityAllowlist("theme bad!cap");
  assert.equal(invalid.valid, false);
  assert.equal(invalid.allows("theme"), false, "invalid capability set must fail closed");

  const island = createHeadlessWebIsland({
    islandId: "widget-42",
    capabilities: "theme tool:lookup",
    origin: "https://host.example"
  });
  const snap = island.getInternalsSnapshot();
  assert.equal(snap.formAssociated, true);
  assert.equal(snap.validityValid, true);
  assert.ok(snap.formValue.includes("tool:lookup"));

  island.setAttribute("capabilities", "bad$$token");
  const badSnap = island.getInternalsSnapshot();
  assert.equal(badSnap.validityValid, false);
  assert.ok(badSnap.validationMessage.includes("Invalid capability"));

  island.setAttribute("capabilities", "theme tool:lookup");
  const contract = island.toFrameContract("https://host.example");
  assert.equal(verifyFrameContractMessage(contract, "https://host.example", "widget-42").valid, true);
  assert.equal(verifyFrameContractMessage(contract, "https://evil.example", "widget-42").valid, false);
  assert.equal(verifyFrameContractMessage(contract, "https://host.example", "wrong-id").valid, false);
});

test("defineWebIslandElement registers real Custom Element + ElementInternals when DOM constructors exist", () => {
  const definedMap = new Map();
  class FakeCSSStyleSheet {
    constructor() {
      this.cssText = "";
    }
    replaceSync(text) {
      this.cssText = String(text);
    }
  }

  class FakeHTMLElement {
    constructor() {
      this._attrs = new Map();
      this.shadowRoot = null;
    }
    attachShadow() {
      this.shadowRoot = {
        children: [],
        adoptedStyleSheets: [],
        replaceChildren(...nodes) {
          this.children = nodes;
        }
      };
      return this.shadowRoot;
    }
    attachInternals() {
      let formVal = null;
      let valid = true;
      return {
        role: null,
        ariaLabel: null,
        states: new Set(),
        setFormValue(v) {
          formVal = v;
        },
        setValidity(flags) {
          valid = !Object.values(flags || {}).some(Boolean);
        },
        get validity() {
          return { valid };
        },
        get formValue() {
          return formVal;
        }
      };
    }
    setAttribute(k, v) {
      this._attrs.set(k, String(v));
      if (typeof this.attributeChangedCallback === "function") {
        this.attributeChangedCallback();
      }
    }
    getAttribute(k) {
      return this._attrs.get(k) ?? null;
    }
  }

  const fakeDoc = {
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        className: "",
        textContent: "",
        children: [],
        append(...n) {
          this.children.push(...n);
        }
      };
    }
  };

  const res = defineWebIslandElement({
    HTMLElement: FakeHTMLElement,
    CSSStyleSheet: FakeCSSStyleSheet,
    document: fakeDoc,
    location: { origin: "https://dom.example" },
    customElements: {
      get: (name) => definedMap.get(name),
      define: (name, ctor) => definedMap.set(name, ctor)
    }
  });

  assert.equal(res.mode, "native-dom");
  assert.equal(res.defined, true);
  const Ctor = definedMap.get("web-island");
  const el = new Ctor();
  el.setAttribute("island-id", "dom-1");
  el.setAttribute("capabilities", "resize tool:eval");
  assert.equal(el.allows("tool:eval"), true);
  const snap = el.getInternalsSnapshot();
  assert.equal(snap.hasNativeInternals, true);
  assert.equal(snap.validityValid, true);
  assert.equal(snap.iframeMounted, true);
  assert.equal(snap.adoptedStyleSheetsActive, true);
  assert.equal(el.shadowRoot.adoptedStyleSheets.length, 1);
  assert.equal(
    el.shadowRoot.children.some((n) => n.tagName === "STYLE"),
    false,
    "must not inject inline <style> blocked by strict CSP"
  );
  const iframeNode = el.shadowRoot.children.find((n) => n.tagName === "IFRAME");
  assert.ok(iframeNode, "expected sandboxed <iframe> mounted inside <web-island> shadow DOM");
  assert.equal(iframeNode.sandbox, "allow-scripts");
  const envelope = serializeFrameContract(el.toFrameContract("https://dom.example"));
  assert.equal(envelope.islandId, "dom-1");
});

test("Connection-Allowlist parser enforces fail-closed semantics on empty () and malformed headers", () => {
  const empty = parseConnectionAllowlistHeader("()", "https://app.example");
  assert.equal(empty.valid, true);
  assert.equal(empty.failClosed, true);
  assert.equal(empty.mode, "deny-all");
  assert.equal(evaluateEgressRequest(empty, "https://app.example/api").allowed, false);
  assert.equal(evaluateEgressRequest(empty, "https://external.example/x").allowed, false);
  assert.equal(evaluateEgressRequest(empty, "data:text/plain,ok").allowed, true);

  for (const badHeader of [null, "", "https://unwrapped.example", '(response-origin "unterminated', "(unknown-token)"]) {
    const parsed = parseConnectionAllowlistHeader(badHeader, "https://app.example");
    assert.equal(parsed.valid, false);
    assert.equal(parsed.failClosed, true);
    assert.equal(parsed.mode, "deny-all");
    assert.equal(evaluateEgressRequest(parsed, "https://app.example/api").allowed, false);
  }
});

test("Connection-Allowlist URLPattern + CSP connect-src intersection and guardedFetch violation reporting", async () => {
  const allowlist = parseConnectionAllowlistHeader(
    '(response-origin "https://api.example.com/v1/*" "https://*.cdn.example"); report-to=egress',
    "https://edge.example"
  );
  assert.equal(allowlist.valid, true);
  assert.equal(allowlist.reportTo, "egress");

  assert.equal(evaluateEgressRequest(allowlist, "https://edge.example/api/specs").allowed, true);
  assert.equal(evaluateEgressRequest(allowlist, "https://api.example.com/v1/tools").allowed, true);
  assert.equal(evaluateEgressRequest(allowlist, "https://api.example.com/v2/tools").allowed, false);
  assert.equal(evaluateEgressRequest(allowlist, "https://static.cdn.example/lib.js").allowed, true);
  assert.equal(evaluateEgressRequest(allowlist, "https://cdn.example/lib.js").allowed, false);

  const csp = parseCspConnectSrc("default-src 'none'; connect-src 'self' https://*.cdn.example", "https://edge.example");
  assert.equal(evaluateEgressRequest(allowlist, "https://edge.example/api/specs", csp).allowed, true);
  assert.equal(evaluateEgressRequest(allowlist, "https://static.cdn.example/lib.js", csp).allowed, true);
  const blockedByCsp = evaluateEgressRequest(allowlist, "https://api.example.com/v1/tools", csp);
  assert.equal(blockedByCsp.allowed, false);
  assert.equal(blockedByCsp.blockedBy, "csp:connect-src");

  const violations = [];
  const guard = createEgressGuard({
    headerValue: '(response-origin); report-to=egress',
    responseOrigin: "https://edge.example",
    enforce: true,
    fetchImpl: async () => ({ ok: true, status: 200 }),
    onViolation: (v) => violations.push(v)
  });

  const okRes = await guard.guardedFetch("/api/specs");
  assert.equal(okRes.status, 200);
  await assert.rejects(() => guard.guardedFetch("https://evil.example/leak"), TypeError);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].blockedUrl, "https://evil.example/leak");
  assert.equal(violations[0].reportTo, "egress");
});
