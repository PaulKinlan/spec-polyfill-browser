// RFC 9651 Connection-Allowlist parser, CSP connect-src intersection, and guardedFetch wrapper.

const SF_TOKEN_RE = /^[a-zA-Z*][a-zA-Z0-9!#$%&'*+.^_`|~:/-]*$/;

/**
 * Parses an RFC 9651 Structured Field Inner List representing a `Connection-Allowlist` header.
 * Fails closed (`mode: "deny-all"`, `failClosed: true`) on empty `()` OR malformed syntax.
 * @param {string | null | undefined} headerValue
 * @param {string} [responseOrigin]
 */
export function parseConnectionAllowlistHeader(headerValue, responseOrigin = "https://localhost") {
  if (typeof headerValue !== "string") {
    return {
      valid: false,
      failClosed: true,
      mode: /** @type {"deny-all" | "allowlist"} */ ("deny-all"),
      patterns: /** @type {Array<{ kind: string, raw: string, pattern: string }>} */ ([]),
      reportTo: /** @type {string | null} */ (null),
      raw: "",
      reason: "Missing Connection-Allowlist header; failing closed"
    };
  }
  const trimmed = headerValue.trim();
  if (!trimmed.startsWith("(")) {
    return {
      valid: false,
      failClosed: true,
      mode: /** @type {"deny-all" | "allowlist"} */ ("deny-all"),
      patterns: /** @type {Array<{ kind: string, raw: string, pattern: string }>} */ ([]),
      reportTo: /** @type {string | null} */ (null),
      raw: trimmed,
      reason: "Malformed Structured Field Inner List: must begin with '('"
    };
  }

  let idx = 1;
  let inQuotes = false;
  let escaped = false;
  let closeIdx = -1;
  while (idx < trimmed.length) {
    const ch = trimmed[idx];
    if (inQuotes) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === "\"") {
        inQuotes = false;
      }
    } else if (ch === "\"") {
      inQuotes = true;
    } else if (ch === ")") {
      closeIdx = idx;
      break;
    }
    idx += 1;
  }

  if (closeIdx === -1) {
    return {
      valid: false,
      failClosed: true,
      mode: /** @type {"deny-all" | "allowlist"} */ ("deny-all"),
      patterns: [],
      reportTo: null,
      raw: trimmed,
      reason: "Malformed Structured Field Inner List: missing closing ')'"
    };
  }

  const innerContent = trimmed.slice(1, closeIdx).trim();
  const trailing = trimmed.slice(closeIdx + 1).trim();

  /** @type {string | null} */
  let reportTo = null;
  if (trailing.length > 0) {
    if (!trailing.startsWith(";")) {
      return {
        valid: false,
        failClosed: true,
        mode: /** @type {"deny-all" | "allowlist"} */ ("deny-all"),
        patterns: [],
        reportTo: null,
        raw: trimmed,
        reason: `Unexpected trailing characters after inner list: "${trailing}"`
      };
    }
    const params = trailing.slice(1).split(";").map((s) => s.trim()).filter(Boolean);
    for (const param of params) {
      const eqIdx = param.indexOf("=");
      if (eqIdx <= 0) {
        return {
          valid: false,
          failClosed: true,
          mode: /** @type {"deny-all" | "allowlist"} */ ("deny-all"),
          patterns: [],
          reportTo: null,
          raw: trimmed,
          reason: `Malformed parameter "${param}"`
        };
      }
      const key = param.slice(0, eqIdx).trim();
      let val = param.slice(eqIdx + 1).trim();
      if (val.startsWith("\"") && val.endsWith("\"") && val.length >= 2) {
        val = val.slice(1, -1);
      }
      if (key === "report-to") {
        if (!SF_TOKEN_RE.test(val)) {
          return {
            valid: false,
            failClosed: true,
            mode: /** @type {"deny-all" | "allowlist"} */ ("deny-all"),
            patterns: [],
            reportTo: null,
            raw: trimmed,
            reason: `Invalid report-to endpoint token "${val}"`
          };
        }
        reportTo = val;
      }
    }
  }

  if (innerContent.length === 0) {
    return {
      valid: true,
      failClosed: true,
      mode: /** @type {"deny-all" | "allowlist"} */ ("deny-all"),
      patterns: [],
      reportTo,
      raw: trimmed,
      reason: "Empty inner list () revokes all outbound network connections"
    };
  }

  /** @type {Array<{ kind: string, raw: string, pattern: string }>} */
  const patterns = [];
  let cursor = 0;
  while (cursor < innerContent.length) {
    while (cursor < innerContent.length && innerContent[cursor] === " ") {
      cursor += 1;
    }
    if (cursor >= innerContent.length) break;

    if (innerContent[cursor] === "\"") {
      cursor += 1;
      let str = "";
      let esc = false;
      let closed = false;
      while (cursor < innerContent.length) {
        const ch = innerContent[cursor];
        cursor += 1;
        if (esc) {
          str += ch;
          esc = false;
        } else if (ch === "\\") {
          esc = true;
        } else if (ch === "\"") {
          closed = true;
          break;
        } else {
          str += ch;
        }
      }
      if (!closed || !isValidUrlPatternString(str)) {
        return {
          valid: false,
          failClosed: true,
          mode: /** @type {"deny-all" | "allowlist"} */ ("deny-all"),
          patterns: [],
          reportTo: null,
          raw: trimmed,
          reason: `Invalid URLPattern string "${str}" in Connection-Allowlist`
        };
      }
      patterns.push({ kind: "url-pattern", raw: `"${str}"`, pattern: str });
    } else {
      let end = cursor;
      while (end < innerContent.length && innerContent[end] !== " ") {
        end += 1;
      }
      const token = innerContent.slice(cursor, end);
      cursor = end;
      if (token === "response-origin") {
        let originNormalized = responseOrigin;
        try {
          originNormalized = new URL(responseOrigin).origin;
        } catch {
          return {
            valid: false,
            failClosed: true,
            mode: /** @type {"deny-all" | "allowlist"} */ ("deny-all"),
            patterns: [],
            reportTo: null,
            raw: trimmed,
            reason: `Invalid responseOrigin "${responseOrigin}"`
          };
        }
        patterns.push({
          kind: "response-origin",
          raw: "response-origin",
          pattern: `${originNormalized}/*`
        });
      } else {
        return {
          valid: false,
          failClosed: true,
          mode: /** @type {"deny-all" | "allowlist"} */ ("deny-all"),
          patterns: [],
          reportTo: null,
          raw: trimmed,
          reason: `Unsupported unquoted token "${token}" in Connection-Allowlist`
        };
      }
    }
  }

  return {
    valid: true,
    failClosed: false,
    mode: /** @type {"deny-all" | "allowlist"} */ ("allowlist"),
    patterns,
    reportTo,
    raw: trimmed,
    reason: `Parsed ${patterns.length} allowlist pattern(s)`
  };
}

/** @param {string} patternStr */
function isValidUrlPatternString(patternStr) {
  if (!patternStr || typeof patternStr !== "string") return false;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(patternStr)) return false;
  return !/\s/.test(patternStr);
}

/**
 * Parses CSP `connect-src` (falling back to `default-src` when `connect-src` is omitted).
 * @param {string | null | undefined} cspHeader
 * @param {string} [selfOrigin]
 */
export function parseCspConnectSrc(cspHeader, selfOrigin = "https://localhost") {
  if (!cspHeader || typeof cspHeader !== "string" || cspHeader.trim().length === 0) {
    return {
      active: false,
      directive: /** @type {string | null} */ (null),
      mode: /** @type {"unrestricted" | "deny-all" | "wildcard" | "allowlist"} */ ("unrestricted"),
      sources: /** @type {string[]} */ ([])
    };
  }

  /** @type {Map<string, string[]>} */
  const directives = new Map();
  for (const part of cspHeader.split(";")) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const name = tokens[0].toLowerCase();
    directives.set(name, tokens.slice(1));
  }

  const usedDirective = directives.has("connect-src")
    ? "connect-src"
    : directives.has("default-src")
      ? "default-src"
      : null;

  if (!usedDirective) {
    return { active: false, directive: null, mode: /** @type {"unrestricted"} */ ("unrestricted"), sources: [] };
  }

  const tokens = directives.get(usedDirective) || [];
  if (tokens.length === 0 || tokens.includes("'none'")) {
    return { active: true, directive: usedDirective, mode: /** @type {"deny-all"} */ ("deny-all"), sources: [] };
  }
  if (tokens.includes("*")) {
    return { active: true, directive: usedDirective, mode: /** @type {"wildcard"} */ ("wildcard"), sources: ["*"] };
  }

  /** @type {string[]} */
  const sources = [];
  for (const tok of tokens) {
    if (tok === "'self'") {
      try {
        sources.push(`${new URL(selfOrigin).origin}/*`);
      } catch {
        // Ignore invalid selfOrigin.
      }
    } else if (!tok.startsWith("'")) {
      sources.push(tok);
    }
  }
  return { active: true, directive: usedDirective, mode: /** @type {"allowlist"} */ ("allowlist"), sources };
}

/**
 * Matches a concrete target URL against a URLPattern-style string or CSP source expression.
 * @param {string} patternStr
 * @param {URL} targetUrl
 * @returns {boolean}
 */
function matchesPattern(patternStr, targetUrl) {
  if (patternStr === "*") return true;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:$/.test(patternStr)) {
    return targetUrl.protocol === patternStr.toLowerCase();
  }

  const UrlPatternCtor = /** @type {any} */ (globalThis).URLPattern;
  if (typeof UrlPatternCtor === "function") {
    try {
      const pat = new UrlPatternCtor(patternStr);
      if (pat.test(targetUrl.href)) {
        return true;
      }
    } catch {
      // Fall through to deterministic matcher for CSP host/wildcard patterns.
    }
  }

  try {
    const normalized = patternStr.includes("://") ? patternStr : `https://${patternStr}`;
    const schemeSep = normalized.indexOf("://");
    const patProto = normalized.slice(0, schemeSep).toLowerCase() + ":";
    if (patProto !== targetUrl.protocol) return false;

    const rest = normalized.slice(schemeSep + 3);
    const slashIdx = rest.indexOf("/");
    const patAuthority = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
    const patPath = slashIdx === -1 ? "/*" : rest.slice(slashIdx);

    const [patHost, patPort] = patAuthority.split(":");
    if (patPort && patPort !== "*" && (targetUrl.port || defaultPortFor(targetUrl.protocol)) !== patPort) {
      return false;
    }

    const hostLower = targetUrl.hostname.toLowerCase();
    const patHostLower = patHost.toLowerCase();
    if (patHostLower.startsWith("*.")) {
      const suffix = patHostLower.slice(1);
      if (!hostLower.endsWith(suffix) || hostLower.length <= suffix.length) {
        return false;
      }
    } else if (patHostLower !== "*" && patHostLower !== hostLower) {
      return false;
    }

    if (patPath === "/*" || patPath === "*") {
      return true;
    }
    const escaped = patPath
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*");
    return new RegExp(`^${escaped}$`).test(targetUrl.pathname + targetUrl.search);
  } catch {
    return false;
  }
}

/** @param {string} protocol */
function defaultPortFor(protocol) {
  if (protocol === "https:" || protocol === "wss:") return "443";
  if (protocol === "http:" || protocol === "ws:") return "80";
  return "";
}

/**
 * Evaluates a target URL against parsed `Connection-Allowlist` and optional `CSP connect-src`.
 * @param {ReturnType<typeof parseConnectionAllowlistHeader>} allowlistPolicy
 * @param {string} targetUrlString
 * @param {ReturnType<typeof parseCspConnectSrc>} [cspPolicy]
 */
export function evaluateEgressRequest(allowlistPolicy, targetUrlString, cspPolicy) {
  let targetUrl;
  try {
    targetUrl = new URL(targetUrlString);
  } catch {
    return {
      allowed: false,
      blockedBy: "invalid-url",
      matchedPattern: null,
      reason: `Invalid target URL "${String(targetUrlString)}"`
    };
  }

  if (targetUrl.protocol === "about:" || targetUrl.protocol === "data:" || targetUrl.protocol === "blob:") {
    return {
      allowed: true,
      blockedBy: null,
      matchedPattern: `${targetUrl.protocol} (local-scheme-exempt)`,
      reason: `Local scheme ${targetUrl.protocol} is exempt from Connection-Allowlist egress restrictions`
    };
  }

  if (!allowlistPolicy || allowlistPolicy.mode === "deny-all") {
    return {
      allowed: false,
      blockedBy: "connection-allowlist",
      matchedPattern: null,
      reason: allowlistPolicy?.reason || "Blocked by empty/fail-closed Connection-Allowlist"
    };
  }

  const matched = allowlistPolicy.patterns.find((p) => matchesPattern(p.pattern, targetUrl));
  if (!matched) {
    return {
      allowed: false,
      blockedBy: "connection-allowlist",
      matchedPattern: null,
      reason: `Destination ${targetUrl.origin} is not permitted by Connection-Allowlist`
    };
  }

  if (cspPolicy && cspPolicy.active) {
    if (cspPolicy.mode === "deny-all") {
      return {
        allowed: false,
        blockedBy: `csp:${cspPolicy.directive}`,
        matchedPattern: null,
        reason: `Blocked by CSP ${cspPolicy.directive} 'none'`
      };
    }
    if (cspPolicy.mode === "allowlist") {
      const cspMatch = cspPolicy.sources.find((src) => matchesPattern(src, targetUrl));
      if (!cspMatch) {
        return {
          allowed: false,
          blockedBy: `csp:${cspPolicy.directive}`,
          matchedPattern: null,
          reason: `Destination ${targetUrl.origin} is blocked by CSP ${cspPolicy.directive}`
        };
      }
    }
  }

  return {
    allowed: true,
    blockedBy: null,
    matchedPattern: matched.raw,
    reason: `Matched Connection-Allowlist entry ${matched.raw}`
  };
}

/**
 * Creates an interactive egress guard wrapping `fetch` with Connection-Allowlist + CSP enforcement.
 * @param {{
 *   headerValue: string,
 *   cspHeader?: string,
 *   responseOrigin?: string,
 *   enforce?: boolean,
 *   fetchImpl?: typeof fetch,
 *   onViolation?: (report: any) => void
 * }} options
 */
export function createEgressGuard(options) {
  const responseOrigin = options.responseOrigin || "https://localhost";
  const policy = parseConnectionAllowlistHeader(options.headerValue, responseOrigin);
  const cspPolicy = parseCspConnectSrc(options.cspHeader, responseOrigin);
  const enforce = Boolean(options.enforce);
  /** @type {Array<Record<string, any>>} */
  const violations = [];

  /** @param {string} inputUrl */
  function evaluate(inputUrl) {
    const resolved = new URL(String(inputUrl), responseOrigin).href;
    const decision = evaluateEgressRequest(policy, resolved, cspPolicy);
    if (!decision.allowed) {
      const report = {
        type: decision.blockedBy?.startsWith("csp:") ? "csp-violation" : "connection-allowlist",
        blockedUrl: resolved,
        effectiveDirective: "connect-src",
        reportTo: policy.reportTo,
        reason: decision.reason,
        timestamp: new Date().toISOString()
      };
      violations.push(report);
      if (typeof options.onViolation === "function") {
        options.onViolation(report);
      }
    }
    return decision;
  }

  /**
   * @param {any} input
   * @param {any} [init]
   */
  async function guardedFetch(input, init) {
    const urlStr = typeof input === "string" ? input : input?.url || String(input);
    const decision = evaluate(urlStr);
    if (!decision.allowed && enforce) {
      throw new TypeError(`Egress blocked by declarative-egress-guard (${decision.blockedBy}): ${decision.reason}`);
    }
    if (typeof options.fetchImpl === "function") {
      return options.fetchImpl(input, init);
    }
    return {
      ok: decision.allowed,
      status: decision.allowed ? 200 : 0,
      dryRunBlocked: !decision.allowed,
      decision
    };
  }

  return {
    policy,
    cspPolicy,
    violations,
    evaluate,
    guardedFetch
  };
}
