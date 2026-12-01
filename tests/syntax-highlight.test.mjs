import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  detectLanguage,
  highlightElement,
  tokenizeCode,
} from "../public/lib/syntax-highlight.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

describe("CSP-safe syntax highlighter", () => {
  it("tokenizes JS + HTML setup snippets losslessly without misparsing comparisons", () => {
    const sample = [
      "<!-- 1. Page HTML Setup (public/index.html) -->",
      '<web-island id="live-island" capabilities="theme resize tool:lookup_spec"></web-island>',
      "// Comparison must not misparse as an HTML tag",
      "const ok = passedCount < totalCount && iterations >= 25;",
      'const report = await runSpecConformanceSuite({ navigator, window });',
    ].join("\n");

    assert.equal(detectLanguage(sample), "js");
    const tokens = tokenizeCode(sample, "js");
    assert.equal(tokens.map((t) => t.value).join(""), sample);

    const types = new Set(tokens.map((t) => t.type));
    assert.ok(types.has("cm"), "Expected comments highlighted");
    assert.ok(types.has("tag"), "Expected HTML tags highlighted");
    assert.ok(types.has("attr"), "Expected HTML attributes highlighted");
    assert.ok(types.has("str"), "Expected strings highlighted");
    assert.ok(types.has("kw"), "Expected JS keywords highlighted");
    assert.ok(types.has("num"), "Expected numbers highlighted");
    assert.ok(types.has("fn"), "Expected function calls highlighted");

    const totalCountToken = tokens.find((t) => t.value.includes("totalCount"));
    assert.equal(totalCountToken?.type, "plain");
  });

  it("tokenizes conformance JSON reports losslessly with status colors", () => {
    const sample = JSON.stringify(
      {
        status: "ok",
        nativeSupport: "native",
        rejectedStatus: "rejected",
        totalAssertions: 15,
        installed: true,
      },
      null,
      2,
    );

    assert.equal(detectLanguage(sample), "json");
    const tokens = tokenizeCode(sample, "json");
    assert.equal(tokens.map((t) => t.value).join(""), sample);

    assert.ok(tokens.some((t) => t.type === "key" && t.value === '"status"'));
    assert.ok(tokens.some((t) => t.type === "ok" && t.value === '"ok"'));
    assert.ok(tokens.some((t) => t.type === "ok" && t.value === '"native"'));
    assert.ok(tokens.some((t) => t.type === "deny" && t.value === '"rejected"'));
    assert.ok(tokens.some((t) => t.type === "num" && t.value === "15"));
    assert.ok(tokens.some((t) => t.type === "kw" && t.value === "true"));
  });

  it("tokenizes HTTP probe header wire snippets losslessly", () => {
    const sample = [
      "Connection-Allowlist: ()",
      'Reporting-Endpoints: allowlist="https://example.workers.dev/api/egress-report"',
      "GET /probe/connection-allowlist -> 200 ALLOWED",
      "POST /api/egress-report -> 204",
    ].join("\n");

    assert.equal(detectLanguage(sample), "wire");
    const tokens = tokenizeCode(sample, "wire");
    assert.equal(tokens.map((t) => t.value).join(""), sample);

    assert.ok(tokens.some((t) => t.type === "hdr" && t.value === "Connection-Allowlist:"));
    assert.ok(tokens.some((t) => t.type === "hdr" && t.value === "Reporting-Endpoints:"));
    assert.ok(tokens.some((t) => t.type === "kw" && t.value === "GET"));
    assert.ok(tokens.some((t) => t.type === "str" && t.value === "/probe/connection-allowlist"));
    assert.ok(tokens.some((t) => t.type === "ok" && t.value === "200"));
  });

  it("highlights DOM elements using DocumentFragment and textContent without HTML sinks", () => {
    /** @type {Array<any>} */
    let replacedNodes = [];
    const mockDoc = {
      createDocumentFragment() {
        /** @type {Array<any>} */
        const children = [];
        return {
          children,
          appendChild(node) {
            children.push(node);
            return node;
          },
        };
      },
      createTextNode(data) {
        return { nodeType: 3, textContent: data };
      },
      createElement(tag) {
        return { nodeType: 1, tagName: tag.toUpperCase(), className: "", textContent: "" };
      },
    };
    const codeEl = {
      textContent: "",
      dataset: { lang: "json" },
      ownerDocument: mockDoc,
      replaceChildren(fragment) {
        replacedNodes = fragment.children;
      },
    };

    highlightElement(codeEl, '{"passed": 15}');
    assert.equal(codeEl.dataset.highlighted, "true");
    assert.equal(replacedNodes.map((n) => n.textContent).join(""), '{"passed": 15}');
    assert.ok(replacedNodes.some((n) => n.className === "hl-key" && n.textContent === '"passed"'));
    assert.ok(replacedNodes.some((n) => n.className === "hl-num" && n.textContent === "15"));
  });

  it("keeps client, polyfill library, worker, and HTML free of unsafe sinks and inline handlers", () => {
    const files = [
      "public/app.js",
      "public/lib/spec-polyfills.js",
      "public/lib/syntax-highlight.js",
      "src/worker.ts",
    ];
    const unsafeSinkRe =
      /\b(innerHTML|outerHTML|insertAdjacentHTML|setHTMLUnsafe|createContextualFragment|document\.write)\b|\beval\s*\(|\bnew\s+Function\b|\bsrcdoc\b/;

    for (const rel of files) {
      const src = fs.readFileSync(path.join(root, rel), "utf8");
      assert.equal(unsafeSinkRe.test(src), false, `Unsafe sink detected in ${rel}`);
    }

    const html = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
    const liveHtml = html.replace(/<code[\s\S]*?<\/code>/gi, "");
    assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(liveHtml), false, "Inline <script> found in index.html");
    assert.equal(/\son[a-z]+\s*=/i.test(liveHtml), false, "Inline on*= attribute found in index.html");
  });
});
