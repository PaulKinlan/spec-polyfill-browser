# spec-polyfill-browser

Standalone browser conformance suite, polyfill registry, and Cloudflare Worker edge probe for emerging Web + AI platform standards:

1. **`navigator.modelContext` (WebMCP)** — `registerTool(def, { signal })`, `unregisterTool(name)`, `provideContext({ tools })`, `clearContext()`, and JSON Schema input validation prior to execution.
2. **`<web-island>` Custom Element v1 + `ElementInternals`** — `formAssociated` participation, ARIA state sync, `capabilities="theme resize tool:search"` parsing, and origin-checked cross-frame `postMessage` contract serialization.
3. **`Connection-Allowlist` & `CSP connect-src` Egress Guard** — RFC 9651 Structured Field Inner List parsing (including fail-closed empty `()` and malformed header handling), URLPattern matching, `guardedFetch` enforcement, and a live `GET /probe/connection-allowlist` Worker route emitting `Connection-Allowlist: ()` + `Reporting-Endpoints`.

## Motivating Essays & Specifications

- [WebMCP is the new Web Intents](https://aifoc.us/webmcp-is-the-new-web-intents/)
- [Embedding](https://aifoc.us/embedding/)
- [The browser is the sandbox](https://aifoc.us/the-browser-is-the-sandbox/)
- [WebMCP Specification](https://webmachinelearning.github.io/webmcp/)
- [WICG Connection Allowlists](https://wicg.github.io/connection-allowlists)

## Commands

```sh
npm install
npm run types
npm run check
npm run dev
npm run deploy
```

## Endpoints

- `GET /` — Interactive conformance UI and dark Wire Inspector served with explicit `Content-Security-Policy` headers.
- `GET /api/specs` — Returns proposal metadata, motivating essay URLs, specification URLs, and assertion contracts.
- `GET /probe/connection-allowlist` — Returns a live HTML probe document with `Connection-Allowlist: (); report-to=allowlist` and `Reporting-Endpoints` so browser engines can be verified side by side with the polyfill.
- `GET /island-frame` — Serves the opaque sandboxed iframe document mounted inside `<web-island>`.
- `POST /api/egress-report` — Receives `application/reports+json` violation payloads with a streaming 32 KiB body cap.
