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

test("Worker GET /probe/connection-allowlist emits Connection-Allowlist: () and Reporting-Endpoints", async () => {
  const ctx = makeCtx();
  const res = await worker.fetch(
    new Request("https://spec-polyfill-browser.kinlan-test.workers.dev/probe/connection-allowlist"),
    mockEnv,
    ctx
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Connection-Allowlist"), "()");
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

test("Worker POST /api/egress-report accepts reports and unknown /api/* returns 404", async () => {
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

  const missingRes = await worker.fetch(new Request("https://example.workers.dev/api/does-not-exist"), mockEnv, ctx);
  assert.equal(missingRes.status, 404);
});
