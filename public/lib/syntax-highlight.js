const JS_KEYWORDS = new Set([
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "default",
  "else",
  "export",
  "extends",
  "false",
  "for",
  "from",
  "function",
  "if",
  "import",
  "in",
  "let",
  "new",
  "null",
  "of",
  "return",
  "static",
  "switch",
  "throw",
  "true",
  "try",
  "typeof",
  "undefined",
  "var",
  "while",
]);

/**
 * Push a token while ignoring empty strings and merging adjacent tokens of the same type.
 * @param {Array<{ type: string, value: string }>} tokens
 * @param {string} type
 * @param {string} value
 */
function pushToken(tokens, type, value) {
  if (!value) return;
  const last = tokens[tokens.length - 1];
  if (last && last.type === type) {
    last.value += value;
  } else {
    tokens.push({ type, value });
  }
}

/**
 * @param {string} src
 * @param {number} start
 * @param {string} quoteChar
 * @returns {number}
 */
function readQuoted(src, start, quoteChar) {
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\") {
      i += Math.min(2, src.length - i);
      continue;
    }
    if (ch === quoteChar) {
      return i + 1;
    }
    if (quoteChar !== "`" && ch === "\n") {
      return i;
    }
    i += 1;
  }
  return src.length;
}

/**
 * Attempt to parse an HTML tag (<tag attr="val"> or </tag>) strictly so JS
 * relational comparisons like `a < b` are never misread as markup.
 * @param {string} src
 * @param {number} start
 */
function tryTokenizeHtmlTag(src, start) {
  if (src[start] !== "<") return null;
  let i = start + 1;
  const isClosing = src[i] === "/";
  if (isClosing) i += 1;

  if (i >= src.length || !/[A-Za-z]/.test(src[i])) return null;
  while (i < src.length && /[A-Za-z0-9-]/.test(src[i])) i += 1;

  if (start > 0 && /[A-Za-z0-9_$]/.test(src[start - 1])) return null;

  const out = [];
  out.push({ type: "tag", value: src.slice(start, i) });

  while (i < src.length) {
    const ch = src[i];
    if (ch === "\n" || ch === "\r") {
      return null;
    }
    if (ch === " " || ch === "\t") {
      const wsStart = i;
      while (i < src.length && (src[i] === " " || src[i] === "\t")) i += 1;
      out.push({ type: "plain", value: src.slice(wsStart, i) });
      continue;
    }
    if (ch === ">") {
      out.push({ type: "tag", value: ">" });
      return { end: i + 1, tokens: out };
    }
    if (ch === "/" && src[i + 1] === ">") {
      out.push({ type: "tag", value: "/>" });
      return { end: i + 2, tokens: out };
    }
    if (!isClosing && /[A-Za-z_:]/.test(ch)) {
      const attrStart = i;
      while (i < src.length && /[A-Za-z0-9_.:-]/.test(src[i])) i += 1;
      out.push({ type: "attr", value: src.slice(attrStart, i) });
      while (i < src.length && (src[i] === " " || src[i] === "\t")) {
        out.push({ type: "plain", value: src[i] });
        i += 1;
      }
      if (src[i] === "=") {
        out.push({ type: "plain", value: "=" });
        i += 1;
        while (i < src.length && (src[i] === " " || src[i] === "\t")) {
          out.push({ type: "plain", value: src[i] });
          i += 1;
        }
        const valCh = src[i];
        if (valCh === '"' || valCh === "'") {
          const endStr = readQuoted(src, i, valCh);
          out.push({ type: "str", value: src.slice(i, endStr) });
          i = endStr;
        } else {
          const valStart = i;
          while (i < src.length && /[A-Za-z0-9_.:/-]/.test(src[i])) i += 1;
          if (i === valStart) return null;
          out.push({ type: "str", value: src.slice(valStart, i) });
        }
      }
      continue;
    }
    return null;
  }
  return null;
}

/**
 * Tokenize JavaScript and embedded HTML markup losslessly.
 * @param {string} src
 */
function tokenizeJsAndMarkup(src) {
  const tokens = [];
  let i = 0;

  while (i < src.length) {
    if (src.startsWith("<!--", i)) {
      const close = src.indexOf("-->", i + 4);
      const end = close === -1 ? src.length : close + 3;
      pushToken(tokens, "cm", src.slice(i, end));
      i = end;
      continue;
    }

    if (src[i] === "/" && src[i + 1] === "/") {
      const nl = src.indexOf("\n", i + 2);
      const end = nl === -1 ? src.length : nl;
      pushToken(tokens, "cm", src.slice(i, end));
      i = end;
      continue;
    }

    if (src[i] === "/" && src[i + 1] === "*") {
      const close = src.indexOf("*/", i + 2);
      const end = close === -1 ? src.length : close + 2;
      pushToken(tokens, "cm", src.slice(i, end));
      i = end;
      continue;
    }

    if (src[i] === '"' || src[i] === "'" || src[i] === "`") {
      const quote = src[i];
      const end = readQuoted(src, i, quote);
      const raw = src.slice(i, end);
      if (quote === '"') {
        let j = end;
        while (j < src.length && (src[j] === " " || src[j] === "\t")) j += 1;
        if (src[j] === ":") {
          pushToken(tokens, "key", raw);
          i = end;
          continue;
        }
      }
      pushToken(tokens, "str", raw);
      i = end;
      continue;
    }

    if (src[i] === "<") {
      const parsedTag = tryTokenizeHtmlTag(src, i);
      if (parsedTag) {
        for (const t of parsedTag.tokens) {
          pushToken(tokens, t.type, t.value);
        }
        i = parsedTag.end;
        continue;
      }
      pushToken(tokens, "plain", "<");
      i += 1;
      continue;
    }

    if (
      /[0-9]/.test(src[i]) &&
      (i === 0 || !/[A-Za-z0-9_$]/.test(src[i - 1]))
    ) {
      const slice = src.slice(i);
      const numMatch = slice.match(/^(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?)/);
      if (numMatch) {
        pushToken(tokens, "num", numMatch[0]);
        i += numMatch[0].length;
        continue;
      }
    }

    if (/[A-Za-z_$]/.test(src[i])) {
      const slice = src.slice(i);
      const idMatch = slice.match(/^[A-Za-z_$][A-Za-z0-9_$]*/);
      if (idMatch) {
        const word = idMatch[0];
        const nextChar = src[i + word.length];
        if (JS_KEYWORDS.has(word)) {
          pushToken(tokens, "kw", word);
        } else if (nextChar === "(") {
          pushToken(tokens, "fn", word);
        } else {
          pushToken(tokens, "plain", word);
        }
        i += word.length;
        continue;
      }
    }

    pushToken(tokens, "plain", src[i]);
    i += 1;
  }

  return tokens;
}

const DENY_JSON_STRINGS = new Set([
  "DENY",
  "BLOCKED",
  "FAIL",
  "rejected",
  "absent",
  "INVALID_TOOL_INPUT",
  "SchemaValidationError",
  "connection-allowlist",
]);

const OK_JSON_STRINGS = new Set([
  "ALLOW",
  "ALLOWED",
  "PASS",
  "ok",
  "native",
]);

/**
 * Tokenize JSON losslessly with distinct classes for keys, strings, numbers, keywords, and status values.
 * @param {string} src
 */
function tokenizeJson(src) {
  const tokens = [];
  let i = 0;

  while (i < src.length) {
    if (src[i] === '"') {
      const end = readQuoted(src, i, '"');
      const raw = src.slice(i, end);
      let j = end;
      while (j < src.length && (src[j] === " " || src[j] === "\t")) j += 1;
      if (src[j] === ":") {
        pushToken(tokens, "key", raw);
      } else {
        const inner = raw.slice(1, -1);
        if (OK_JSON_STRINGS.has(inner)) {
          pushToken(tokens, "ok", raw);
        } else if (DENY_JSON_STRINGS.has(inner)) {
          pushToken(tokens, "deny", raw);
        } else {
          pushToken(tokens, "str", raw);
        }
      }
      i = end;
      continue;
    }

    if (
      (src[i] === "-" && /[0-9]/.test(src[i + 1] || "")) ||
      /[0-9]/.test(src[i])
    ) {
      const numMatch = src
        .slice(i)
        .match(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/);
      if (numMatch) {
        pushToken(tokens, "num", numMatch[0]);
        i += numMatch[0].length;
        continue;
      }
    }

    if (/[a-z]/.test(src[i]) && (i === 0 || !/[A-Za-z0-9_]/.test(src[i - 1]))) {
      const kwMatch = src.slice(i).match(/^(?:true|false|null)\b/);
      if (kwMatch) {
        pushToken(tokens, "kw", kwMatch[0]);
        i += kwMatch[0].length;
        continue;
      }
    }

    pushToken(tokens, "plain", src[i]);
    i += 1;
  }

  return tokens;
}

const WIRE_INLINE_PATTERN =
  /(?:\/(?:api|probe)\/[A-Za-z0-9/_-]+|\b(?:GET|HEAD|POST|PUT|DELETE|HTTP)\b|\b(?:200|204|400|403|404|405|413|500)\b|\b(?:ALLOWED|ALLOW|PASS|BLOCKED|DENY|FAIL)\b)/g;

/**
 * @param {string} text
 */
function classifyWireMatch(text) {
  if (text.startsWith("/")) return "str";
  if (text === "200" || text === "204" || text === "ALLOW" || text === "ALLOWED" || text === "PASS") {
    return "ok";
  }
  if (
    text === "GET" ||
    text === "HEAD" ||
    text === "POST" ||
    text === "PUT" ||
    text === "DELETE" ||
    text === "HTTP"
  ) {
    return "kw";
  }
  return "deny";
}

/**
 * @param {Array<{ type: string, value: string }>} tokens
 * @param {string} line
 */
function tokenizeWireLine(tokens, line) {
  const trimmed = line.trimStart();
  if (trimmed.startsWith("//")) {
    pushToken(tokens, "cm", line);
    return;
  }
  if (
    trimmed.startsWith("{") ||
    trimmed.startsWith("}") ||
    trimmed.startsWith("[") ||
    trimmed.startsWith("]") ||
    trimmed.startsWith('"')
  ) {
    for (const t of tokenizeJson(line)) {
      pushToken(tokens, t.type, t.value);
    }
    return;
  }

  let cursor = 0;
  const headerMatch = line.match(
    /^(\s*)((?:Connection-Allowlist|Reporting-Endpoints|Content-Security-Policy|Content-Type|Cache-Control|X-Content-Type-Options):)/i
  );
  if (headerMatch) {
    pushToken(tokens, "plain", headerMatch[1]);
    pushToken(tokens, "hdr", headerMatch[2]);
    cursor = headerMatch[0].length;
  }

  const rest = line.slice(cursor);
  WIRE_INLINE_PATTERN.lastIndex = 0;
  let lastIdx = 0;
  let match;
  while ((match = WIRE_INLINE_PATTERN.exec(rest)) !== null) {
    if (match.index > lastIdx) {
      pushToken(tokens, "plain", rest.slice(lastIdx, match.index));
    }
    pushToken(tokens, classifyWireMatch(match[0]), match[0]);
    lastIdx = match.index + match[0].length;
  }
  if (lastIdx < rest.length) {
    pushToken(tokens, "plain", rest.slice(lastIdx));
  }
}

/**
 * Tokenize HTTP wire output losslessly.
 * @param {string} src
 */
function tokenizeWire(src) {
  const tokens = [];
  const lines = src.split("\n");
  for (let idx = 0; idx < lines.length; idx += 1) {
    if (idx > 0) pushToken(tokens, "plain", "\n");
    tokenizeWireLine(tokens, lines[idx]);
  }
  return tokens;
}

/**
 * Detect highlighting language from snippet contents.
 * @param {string} source
 * @returns {"js" | "json" | "wire" | "plain"}
 */
export function detectLanguage(source) {
  const src = String(source ?? "");
  const trimmed = src.trim();
  if (!trimmed) return "plain";

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      JSON.parse(trimmed);
      return "json";
    } catch {
      if (
        trimmed.startsWith("{") &&
        /^\{\s*(?:"[^"]+"\s*:|\})/.test(trimmed)
      ) {
        return "json";
      }
    }
  }

  if (/^(?:Connection-Allowlist|Reporting-Endpoints|Content-Security-Policy):/im.test(src)) {
    return "wire";
  }

  if (
    /(?:^|\n)\s*(?:export\s|import\s|const\s|let\s|async\s|function\s|class\s|await\s|\/\/|<!--|<[A-Za-z][A-Za-z0-9-]*[\s>])/.test(
      src
    )
  ) {
    return "js";
  }

  return "plain";
}

/**
 * Tokenize source text losslessly for CSP-safe span-based highlighting.
 * @param {string} source
 * @param {"auto" | "js" | "json" | "wire" | "plain"} [language]
 * @returns {Array<{ type: string, value: string }>}
 */
export function tokenizeCode(source, language = "auto") {
  const src = String(source ?? "");
  if (!src) return [];
  const lang = language === "auto" ? detectLanguage(src) : language;
  if (lang === "json") return tokenizeJson(src);
  if (lang === "wire") return tokenizeWire(src);
  if (lang === "js") return tokenizeJsAndMarkup(src);
  return [{ type: "plain", value: src }];
}

/**
 * Highlight a <code> or <pre> element in place using DocumentFragment and text nodes only.
 * Avoids HTML string parsing sinks completely.
 * @param {import('./syntax-highlight.d.ts').HighlightTargetElement | null} codeEl
 * @param {string | null} [sourceText]
 * @param {"auto" | "js" | "json" | "wire" | "plain"} [language]
 */
export function highlightElement(codeEl, sourceText, language = "auto") {
  if (!codeEl) return;
  const text =
    sourceText === undefined || sourceText === null
      ? codeEl.textContent ?? ""
      : String(sourceText);
  const rawLang =
    language === "auto"
      ? codeEl.dataset?.lang || "auto"
      : language;
  const effectiveLang =
    rawLang === "js" || rawLang === "json" || rawLang === "wire" || rawLang === "plain"
      ? rawLang
      : "auto";
  const tokens = tokenizeCode(text, effectiveLang);
  const doc = codeEl.ownerDocument;
  const fragment = doc.createDocumentFragment();

  for (const token of tokens) {
    if (token.type === "plain") {
      fragment.appendChild(doc.createTextNode(token.value));
    } else {
      const span = doc.createElement("span");
      span.className = `hl-${token.type}`;
      span.textContent = token.value;
      fragment.appendChild(span);
    }
  }

  codeEl.replaceChildren(fragment);
  if (codeEl.dataset) {
    codeEl.dataset.highlighted = "true";
  }
}
