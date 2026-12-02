import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.ts";

function makeCtx() {
  const pending = [];
  return {
    waitUntil(promise) {
      pending.push(Promise.resolve(promise));
    },
    passThroughOnException() {},
    async flush() {
      await Promise.all(pending);
    }
  };
}

const STATIC_PATHS = new Set([
  "/",
  "/index.html",
  "/styles.css",
  "/app.js",
  "/lib/spec-polyfills.js",
  "/lib/spec-metadata.js",
  "/lib/model-context.js",
  "/lib/web-island.js",
  "/lib/egress-guard.js",
  "/lib/conformance-runner.js",
  "/lib/syntax-highlight.js",
]);

const mockEnv = {
  ASSETS: {
    async fetch(request) {
      const url = new URL(request.url);
      if (STATIC_PATHS.has(url.pathname)) {
        return new Response("/* asset */", {
          status: 200,
          headers: {
            "Content-Type": url.pathname.endsWith(".js")
              ? "application/javascript; charset=utf-8"
              : url.pathname.endsWith(".css")
                ? "text/css; charset=utf-8"
                : "text/html; charset=utf-8",
            "X-Frame-Options": "DENY"
          }
        });
      }
      return new Response("Not Found", { status: 404 });
    }
  }
};

test("Worker static assets attach frame-ancestors CSP, Cache-Control: no-cache, and strip X-Frame-Options", async () => {
  const ctx = makeCtx();
  for (const pathname of STATIC_PATHS) {
    const res = await worker.fetch(
      new Request(`https://spec-polyfill-browser.kinlan-test.workers.dev${pathname}`),
      mockEnv,
      ctx
    );
    assert.equal(res.status, 200, `Expected 200 for ${pathname}`);
    const csp = res.headers.get("Content-Security-Policy") || "";
    assert.ok(csp.includes("frame-ancestors 'self' https://aifoc.us https://*.aifoc.us http://localhost:* http://127.0.0.1:*"));
    assert.ok(csp.includes("frame-src 'self'"));
    assert.ok(csp.includes("object-src 'none'"));
    assert.ok(csp.includes("base-uri 'self'"));
    assert.ok(csp.includes("form-action 'self'"));
    assert.equal(res.headers.get("X-Frame-Options"), null);
    assert.equal(res.headers.get("Cache-Control"), "no-cache");
    assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  }
});

test("Worker GET /api/specs returns 3 spec proposals and endpoints", async () => {
  const ctx = makeCtx();
  const res = await worker.fetch(new Request("https://example.workers.dev/api/specs"), mockEnv, ctx);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.specs.length, 3);
  assert.equal(data.endpoints.probeConnectionAllowlist, "/probe/connection-allowlist");
});

test("Worker GET /probe/connection-allowlist emits Connection-Allowlist: (); report-to=allowlist and Reporting-Endpoints", async () => {
  const ctx = makeCtx();
  const res = await worker.fetch(
    new Request("https://spec-polyfill-browser.kinlan-test.workers.dev/probe/connection-allowlist"),
    mockEnv,
    ctx
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Connection-Allowlist"), "(); report-to=allowlist");
  assert.equal(
    res.headers.get("Reporting-Endpoints"),
    'allowlist="https://spec-polyfill-browser.kinlan-test.workers.dev/api/egress-report"'
  );
  const csp = res.headers.get("Content-Security-Policy") || "";
  assert.ok(csp.includes("connect-src 'self'"));
  assert.ok(csp.includes("script-src 'sha256-"));
  assert.ok(csp.includes("frame-ancestors 'self' https://aifoc.us"));
  const body = await res.text();
  assert.equal(body.includes("innerHTML"), false);
});

test("Worker GET /island-frame serves sandboxed iframe document and HEAD routes succeed cleanly", async () => {
  const ctx = makeCtx();
  const frameRes = await worker.fetch(
    new Request("https://spec-polyfill-browser.kinlan-test.workers.dev/island-frame"),
    mockEnv,
    ctx
  );
  assert.equal(frameRes.status, 200);
  const csp = frameRes.headers.get("Content-Security-Policy") || "";
  assert.ok(csp.includes("connect-src 'none'"));
  assert.ok(csp.includes("script-src 'sha256-"));
  const body = await frameRes.text();
  assert.equal(body.includes("innerHTML"), false);

  for (const path of ["/api/specs", "/probe/connection-allowlist", "/island-frame", "/api/egress-report", "/"]) {
    const headRes = await worker.fetch(
      new Request(`https://spec-polyfill-browser.kinlan-test.workers.dev${path}`, { method: "HEAD" }),
      mockEnv,
      ctx
    );
    assert.equal(headRes.status, 200, `Expected HEAD 200 for ${path}`);
    assert.equal(await headRes.text(), "");
  }
});

test("Worker POST /api/egress-report enforces streaming byte cap without Content-Length and stores recent reports", async () => {
  const ctx = makeCtx();
  const reportRes = await worker.fetch(
    new Request("https://example.workers.dev/api/egress-report", {
      method: "POST",
      headers: { "Content-Type": "application/reports+json" },
      body: JSON.stringify([{ type: "connection-allowlist" }])
    }),
    mockEnv,
    ctx
  );
  assert.equal(reportRes.status, 204);
  await ctx.flush();

  const recentRes = await worker.fetch(new Request("https://example.workers.dev/api/egress-report"), mockEnv, ctx);
  assert.equal(recentRes.status, 200);
  const recentData = await recentRes.json();
  assert.ok(recentData.recentCount >= 1);

  // Oversized streaming body with no Content-Length header must return 413.
  const oversizedStream = new ReadableStream({
    start(controller) {
      const chunk = new Uint8Array(10000).fill(65);
      for (let i = 0; i < 4; i += 1) {
        controller.enqueue(chunk);
      }
      controller.close();
    }
  });
  const bigRes = await worker.fetch(
    new Request("https://example.workers.dev/api/egress-report", {
      method: "POST",
      headers: { "Content-Type": "application/reports+json" },
      body: oversizedStream,
      duplex: "half"
    }),
    mockEnv,
    ctx
  );
  assert.equal(bigRes.status, 413);

  const missingRes = await worker.fetch(new Request("https://example.workers.dev/api/does-not-exist"), mockEnv, ctx);
  assert.equal(missingRes.status, 404);
});

test("Worker GET /api/prefetch-canary records and reports prefetch nonces", async () => {
  const ctx = makeCtx();
  const nonce = "test-prefetch-nonce-1";
  const hitRes = await worker.fetch(
    new Request(`https://example.workers.dev/api/prefetch-canary?nonce=${nonce}`),
    mockEnv,
    ctx
  );
  assert.equal(hitRes.status, 200);
  const hitData = await hitRes.json();
  assert.equal(hitData.ok, true);
  assert.equal(hitData.nonce, nonce);

  const checkRes = await worker.fetch(
    new Request(`https://example.workers.dev/api/prefetch-canary?check=${nonce}`),
    mockEnv,
    ctx
  );
  assert.equal(checkRes.status, 200);
  const checkData = await checkRes.json();
  assert.equal(checkData.observedByWorker, true);
});
