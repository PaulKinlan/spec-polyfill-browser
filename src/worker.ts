import { SPEC_PROPOSALS } from "../public/lib/spec-polyfills.js";

const FRAME_ANCESTORS =
  "frame-ancestors 'self' https://aifoc.us https://*.aifoc.us http://localhost:* http://127.0.0.1:*;";

const MAIN_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  FRAME_ANCESTORS.slice(0, -1)
].join("; ") + ";";

const MOTIVATING_ESSAYS = [
  "https://aifoc.us/webmcp-is-the-new-web-intents/",
  "https://aifoc.us/embedding/",
  "https://aifoc.us/the-browser-is-the-sandbox/"
];

const PRIMARY_SPECS = [
  "https://webmachinelearning.github.io/webmcp/",
  "https://wicg.github.io/connection-allowlists"
];

const MAX_EGRESS_REPORT_BYTES = 32768;
const MAX_RECENT_REPORTS = 5;
const MAX_PREFETCH_NONCES = 20;

interface StoredEgressReport {
  receivedAt: string;
  bytes: number;
  preview: string;
}

const recentReports: StoredEgressReport[] = [];
const recentPrefetchNonces: string[] = [];

async function sha256Base64(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const arr = new Uint8Array(digest);
  let binary = "";
  for (let i = 0; i < arr.length; i += 1) {
    binary += String.fromCharCode(arr[i]);
  }
  return btoa(binary);
}

async function readCappedBytes(
  request: Request,
  maxBytes: number
): Promise<{ ok: true; text: string; bytes: number } | { ok: false; bytes: number }> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, bytes: declared };
    }
  }

  if (!request.body) {
    return { ok: true, text: "", bytes: 0 };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // Ignore stream cancellation failures.
        }
        return { ok: false, bytes: totalBytes };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    ok: true,
    text: new TextDecoder().decode(merged),
    bytes: totalBytes
  };
}

function withSecurityHeaders(
  response: Response,
  extraHeaders: Record<string, string> = {},
  method = "GET"
): Response {
  const headers = new Headers(response.headers);
  headers.set("Content-Security-Policy", MAIN_CSP);
  headers.delete("X-Frame-Options");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  for (const [k, v] of Object.entries(extraHeaders)) {
    headers.set(k, v);
  }
  return new Response(method === "HEAD" ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

async function renderConnectionAllowlistProbe(url: URL, method = "GET"): Promise<Response> {
  const headerValue = "(); report-to=allowlist";
  const styleText = [
    ":root { color-scheme: light dark; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }",
    "body { margin: 0; padding: 12px; background: #faf8f4; color: #161614; font-size: 12px; line-height: 1.5; }",
    "@media (prefers-color-scheme: dark) { body { background: #25221e; color: #e8e4dc; } }",
    ".status { font-weight: 600; margin-bottom: 6px; }",
    "pre { margin: 8px 0 0; padding: 10px; border-radius: 6px; background: #18181b; color: #f4f4f5; overflow-x: auto; font-size: 11px; }"
  ].join("\n");

  const scriptText = `(async () => {
  const statusEl = document.getElementById("probe-status");
  const detailEl = document.getElementById("probe-detail");
  const reports = [];
  const reportingObserverSupported = typeof ReportingObserver === "function";

  if (reportingObserverSupported) {
    try {
      const obs = new ReportingObserver((list) => {
        for (const r of list) {
          reports.push({ type: r.type, url: r.url, body: r.body || null });
        }
      }, { types: ["connection-allowlist", "csp-violation"], buffered: true });
      obs.observe();
    } catch (err) {
      reports.push({ type: "observer-error", message: String(err) });
    }
  }

  const t0 = performance.now();
  let fetchBlocked = false;
  let fetchStatus = null;
  let fetchError = null;

  try {
    const res = await fetch("/api/specs", { cache: "no-store" });
    fetchStatus = res.status;
  } catch (err) {
    fetchBlocked = true;
    fetchError = err instanceof Error ? err.message : String(err);
  }

  await new Promise((r) => setTimeout(r, 30));
  const durationMs = Number((performance.now() - t0).toFixed(3));
  const hasAllowlistReport = reports.some((r) => r.type === "connection-allowlist");
  const nativeEnforced = fetchBlocked || hasAllowlistReport;

  const payload = {
    type: "connection-allowlist-probe",
    headerValue: "(); report-to=allowlist",
    nativeEnforced,
    fetchBlocked,
    fetchStatus,
    fetchError,
    reportingObserverSupported,
    reports,
    durationMs
  };

  if (statusEl) {
    statusEl.textContent = nativeEnforced
      ? "Native Connection-Allowlist: (); report-to=allowlist ENFORCED (outbound fetch blocked by browser)"
      : "Native Connection-Allowlist: (); report-to=allowlist NOT ENFORCED (fetch /api/specs returned HTTP " + String(fetchStatus) + "; polyfill required)";
  }
  if (detailEl) {
    detailEl.textContent = JSON.stringify(payload, null, 2);
  }

  if (window.parent && window.parent !== window) {
    let targetOrigin = window.location.origin;
    try {
      if (document.referrer) {
        const refOrigin = new URL(document.referrer).origin;
        if (refOrigin === window.location.origin || refOrigin.endsWith(".aifoc.us") || refOrigin === "https://aifoc.us") {
          targetOrigin = refOrigin;
        }
      }
    } catch {}
    window.parent.postMessage(payload, targetOrigin);
  }
})();`;

  const [styleHash, scriptHash] = await Promise.all([
    sha256Base64(styleText),
    sha256Base64(scriptText)
  ]);

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Connection-Allowlist Probe</title>
  <style>${styleText}</style>
</head>
<body>
  <div id="probe-status" class="status">Probing Connection-Allowlist: (); report-to=allowlist enforcement...</div>
  <pre id="probe-detail">Initializing ReportingObserver + same-origin fetch probe...</pre>
  <script>${scriptText}</script>
</body>
</html>`;

  const probeCsp = [
    "default-src 'none'",
    "connect-src 'self'",
    `script-src 'sha256-${scriptHash}'`,
    `style-src 'sha256-${styleHash}'`,
    "object-src 'none'",
    "base-uri 'none'",
    FRAME_ANCESTORS.slice(0, -1)
  ].join("; ") + ";";

  return new Response(method === "HEAD" ? null : html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Connection-Allowlist": headerValue,
      "Reporting-Endpoints": `allowlist="${url.origin}/api/egress-report"`,
      "Content-Security-Policy": probeCsp,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin"
    }
  });
}

async function renderIslandFrame(method = "GET"): Promise<Response> {
  const styleText = [
    ":root { color-scheme: light dark; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }",
    "body { margin: 0; padding: 10px 12px; background: #ffffff; color: #161614; font-size: 11.5px; line-height: 1.45; }",
    "@media (prefers-color-scheme: dark) { body { background: #1c1a17; color: #e8e4dc; } .pill { background: #2a2723; border-color: #4d4841; color: #e8e4dc; } .ok { color: #4ade80; } }",
    ".row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-bottom: 6px; }",
    ".pill { display: inline-block; padding: 2px 6px; border-radius: 4px; border: 1px solid #cfc8b8; background: #faf8f4; font-size: 11px; }",
    ".ok { color: #166534; font-weight: 600; }",
    ".meta { opacity: 0.8; }"
  ].join("\n");

  const scriptText = `(() => {
  const originEl = document.getElementById("frame-origin");
  const isolationEl = document.getElementById("frame-isolation");
  const contractEl = document.getElementById("frame-contract");

  let parentBlocked = false;
  try {
    void window.parent.document.title;
  } catch (err) {
    parentBlocked = err && err.name === "SecurityError";
  }

  if (originEl) {
    originEl.textContent = "origin=" + String(window.origin);
  }
  if (isolationEl) {
    isolationEl.textContent = parentBlocked
      ? "window.parent.document -> SecurityError (isolated)"
      : "window.parent.document accessible (not opaque)";
  }

  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || data.type !== "web-island:contract" || data.version !== 1) return;
    if (contractEl) {
      const caps = Array.isArray(data.capabilities) && data.capabilities.length > 0
        ? data.capabilities.join(", ")
        : "none (fail-closed)";
      contractEl.textContent = "contract[" + String(data.islandId) + "] capabilities: " + caps;
    }
  });
})();`;

  const [styleHash, scriptHash] = await Promise.all([
    sha256Base64(styleText),
    sha256Base64(scriptText)
  ]);

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Web Island Sandbox Frame</title>
  <style>${styleText}</style>
</head>
<body>
  <div class="row">
    <span id="frame-origin" class="pill">origin=null</span>
    <span id="frame-isolation" class="ok">Verifying opaque isolation...</span>
  </div>
  <div id="frame-contract" class="meta">Waiting for host web-island:contract message...</div>
  <script>${scriptText}</script>
</body>
</html>`;

  const frameCsp = [
    "default-src 'none'",
    "connect-src 'none'",
    `script-src 'sha256-${scriptHash}'`,
    `style-src 'sha256-${styleHash}'`,
    "object-src 'none'",
    "base-uri 'none'",
    FRAME_ANCESTORS.slice(0, -1)
  ].join("; ") + ";";

  return new Response(method === "HEAD" ? null : html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": frameCsp,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer"
    }
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/api/specs") {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return Response.json({ error: "Method not allowed" }, { status: 405 });
        }
        const headers = {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff"
        };
        if (request.method === "HEAD") {
          return new Response(null, { status: 200, headers });
        }
        return Response.json(
          {
            runtime: "cloudflare-worker",
            generatedAt: new Date().toISOString(),
            motivatingEssays: MOTIVATING_ESSAYS,
            primarySpecs: PRIMARY_SPECS,
            endpoints: {
              specs: "/api/specs",
              probeConnectionAllowlist: "/probe/connection-allowlist",
              islandFrame: "/island-frame",
              egressReport: "/api/egress-report"
            },
            specs: SPEC_PROPOSALS
          },
          { headers }
        );
      }

      if (url.pathname === "/probe/connection-allowlist") {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return Response.json({ error: "Method not allowed" }, { status: 405 });
        }
        return await renderConnectionAllowlistProbe(url, request.method);
      }

      if (url.pathname === "/island-frame") {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return Response.json({ error: "Method not allowed" }, { status: 405 });
        }
        return await renderIslandFrame(request.method);
      }

      if (url.pathname === "/api/egress-report") {
        if (request.method === "POST") {
          const readResult = await readCappedBytes(request, MAX_EGRESS_REPORT_BYTES);
          if (!readResult.ok) {
            return Response.json(
              { error: "Report payload too large", maxBytes: MAX_EGRESS_REPORT_BYTES },
              { status: 413, headers: { "X-Content-Type-Options": "nosniff" } }
            );
          }
          const entry: StoredEgressReport = {
            receivedAt: new Date().toISOString(),
            bytes: readResult.bytes,
            preview: readResult.text.slice(0, 512)
          };
          recentReports.push(entry);
          if (recentReports.length > MAX_RECENT_REPORTS) {
            recentReports.splice(0, recentReports.length - MAX_RECENT_REPORTS);
          }
          ctx.waitUntil(
            Promise.resolve().then(() => {
              console.log(
                JSON.stringify({
                  event: "egress-report",
                  bytes: entry.bytes,
                  preview: entry.preview
                })
              );
            })
          );
          return new Response(null, { status: 204 });
        }
        if (request.method === "GET" || request.method === "HEAD") {
          const headers = {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff"
          };
          if (request.method === "HEAD") {
            return new Response(null, { status: 200, headers });
          }
          return Response.json(
            {
              endpoint: "/api/egress-report",
              status: "ready",
              accepts: "application/reports+json",
              maxBytes: MAX_EGRESS_REPORT_BYTES,
              recentCount: recentReports.length,
              recentReports
            },
            { headers }
          );
        }
        return Response.json({ error: "Method not allowed" }, { status: 405 });
      }

      if (url.pathname === "/api/prefetch-canary") {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return Response.json({ error: "Method not allowed" }, { status: 405 });
        }
        const headers = {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff"
        };
        const checkNonce = url.searchParams.get("check");
        if (checkNonce) {
          if (request.method === "HEAD") {
            return new Response(null, { status: 200, headers });
          }
          return Response.json(
            {
              nonce: checkNonce,
              observedByWorker: recentPrefetchNonces.includes(checkNonce),
              purpose: request.headers.get("sec-purpose") || request.headers.get("purpose") || null
            },
            { headers }
          );
        }
        const nonce = (url.searchParams.get("nonce") || "").slice(0, 64);
        if (nonce && !recentPrefetchNonces.includes(nonce)) {
          recentPrefetchNonces.push(nonce);
          if (recentPrefetchNonces.length > MAX_PREFETCH_NONCES) {
            recentPrefetchNonces.shift();
          }
        }
        if (request.method === "HEAD") {
          return new Response(null, { status: 200, headers });
        }
        return Response.json(
          {
            ok: true,
            nonce: nonce || null,
            secPurpose: request.headers.get("sec-purpose") || request.headers.get("purpose") || null,
            receivedAt: new Date().toISOString()
          },
          { headers }
        );
      }

      if (url.pathname.startsWith("/api/")) {
        return Response.json(
          { error: "Not found", path: url.pathname },
          { status: 404, headers: { "X-Content-Type-Options": "nosniff" } }
        );
      }

      const assetResponse = await env.ASSETS.fetch(request);
      return withSecurityHeaders(
        assetResponse,
        {
          "Cache-Control": "no-cache"
        },
        request.method
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error(
        JSON.stringify({
          message: "worker fetch failed",
          path: url.pathname,
          error: message
        })
      );
      return Response.json(
        { error: "Internal server error" },
        { status: 500, headers: { "X-Content-Type-Options": "nosniff" } }
      );
    }
  }
} satisfies ExportedHandler<Env>;
