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

const mockEnv = {
  ASSETS: {
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/") {
        return new Response("<!doctype html><html><body>ok</body></html>", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" }
        });
      }
      return new Response("Not Found", { status: 404 });
    }
  }
};

test("Worker GET / attaches explicit frame-ancestors and frame-src CSP headers", async () => {
  const ctx = makeCtx();
  const res = await worker.fetch(new Request("https://spec-polyfill-browser.kinlan-test.workers.dev/"), mockEnv, ctx);
  assert.equal(res.status, 200);
  const csp = res.headers.get("Content-Security-Policy") || "";
  assert.ok(csp.includes("frame-ancestors 'self' https://aifoc.us https://*.aifoc.us http://localhost:* http://127.0.0.1:*"));
  assert.ok(csp.includes("frame-src 'self'"));
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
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
