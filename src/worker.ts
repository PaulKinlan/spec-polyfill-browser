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

function withSecurityHeaders(response: Response, extraHeaders: Record<string, string> = {}): Response {
  const headers = new Headers(response.headers);
  headers.set("Content-Security-Policy", MAIN_CSP);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  for (const [k, v] of Object.entries(extraHeaders)) {
    headers.set(k, v);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

async function renderConnectionAllowlistProbe(url: URL): Promise<Response> {
  const styleText = [
    ":root { color-scheme: light; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }",
    "body { margin: 0; padding: 12px; background: #faf8f4; color: #161614; font-size: 12px; line-height: 1.5; }",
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
    headerValue: "()",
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
      ? "Native Connection-Allowlist: () ENFORCED (outbound fetch blocked by browser)"
      : "Native Connection-Allowlist: () NOT ENFORCED (fetch /api/specs returned HTTP " + String(fetchStatus) + "; polyfill required)";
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
  <div id="probe-status" class="status">Probing Connection-Allowlist: () enforcement...</div>
  <pre id="probe-detail">Initializing ReportingObserver + same-origin fetch probe...</pre>
  <script>${scriptText}</script>
</body>
</html>`;

  const probeCsp = [
    "default-src 'none'",
    "connect-src 'self'",
    `script-src 'sha256-${scriptHash}'`,
    `style-src 'sha256-${styleHash}'`,
    FRAME_ANCESTORS.slice(0, -1)
  ].join("; ") + ";";

  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Connection-Allowlist": "()",
      "Reporting-Endpoints": `allowlist="${url.origin}/api/egress-report"`,
      "Content-Security-Policy": probeCsp,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin"
    }
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/api/specs") {
        if (request.method !== "GET") {
          return Response.json({ error: "Method not allowed" }, { status: 405 });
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
              egressReport: "/api/egress-report"
            },
            specs: SPEC_PROPOSALS
          },
          {
            headers: {
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff"
            }
          }
        );
      }

      if (url.pathname === "/probe/connection-allowlist") {
        if (request.method !== "GET") {
          return Response.json({ error: "Method not allowed" }, { status: 405 });
        }
        return await renderConnectionAllowlistProbe(url);
      }

      if (url.pathname === "/api/egress-report") {
        if (request.method === "POST") {
          const contentLength = Number(request.headers.get("content-length") || "0");
          if (contentLength > 32768) {
            return Response.json({ error: "Report payload too large" }, { status: 413 });
          }
          const raw = await request.text();
          ctx.waitUntil(
            Promise.resolve().then(() => {
              console.log(
                JSON.stringify({
                  event: "egress-report",
                  bytes: raw.length,
                  preview: raw.slice(0, 512)
                })
              );
            })
          );
          return new Response(null, { status: 204 });
        }
        if (request.method === "GET") {
          return Response.json(
            {
              endpoint: "/api/egress-report",
              status: "ready",
              accepts: "application/reports+json"
            },
            { headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } }
          );
        }
        return Response.json({ error: "Method not allowed" }, { status: 405 });
      }

      if (url.pathname.startsWith("/api/")) {
        return Response.json(
          { error: "Not found", path: url.pathname },
          { status: 404, headers: { "X-Content-Type-Options": "nosniff" } }
        );
      }

      const assetResponse = await env.ASSETS.fetch(request);
      if (url.pathname === "/" || url.pathname === "/index.html") {
        return withSecurityHeaders(assetResponse, {
          "Cache-Control": "no-cache"
        });
      }
      return withSecurityHeaders(assetResponse);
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
