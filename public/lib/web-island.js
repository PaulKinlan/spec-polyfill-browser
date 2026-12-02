// <web-island> Custom Element v1 with ElementInternals, adoptedStyleSheets, and sandboxed <iframe>.

const CAPABILITY_TOKEN_RE = /^[a-z][a-z0-9-]*(:[a-z0-9_.*-]+)?$/;

/**
 * Parses `<web-island capabilities="...">` allowlist tokens and enforces fail-closed matching.
 * @param {string | null | undefined} [rawAttr]
 */
export function parseCapabilityAllowlist(rawAttr = "") {
  const raw = typeof rawAttr === "string" ? rawAttr.trim() : "";
  const rawTokens = raw.length === 0 ? [] : raw.split(/\s+/);
  /** @type {string[]} */
  const tokens = [];
  /** @type {string[]} */
  const invalidTokens = [];
  const seen = new Set();

  for (const token of rawTokens) {
    const normalized = token.toLowerCase();
    if (!CAPABILITY_TOKEN_RE.test(normalized)) {
      invalidTokens.push(token);
      continue;
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      tokens.push(normalized);
    }
  }

  const toolCapabilities = tokens.filter((t) => t.startsWith("tool:"));
  const uiCapabilities = tokens.filter((t) => !t.startsWith("tool:"));

  /**
   * @param {string} requested
   * @returns {boolean}
   */
  function allows(requested) {
    if (invalidTokens.length > 0 || tokens.length === 0 || typeof requested !== "string") {
      return false;
    }
    const norm = requested.trim().toLowerCase();
    if (seen.has(norm)) return true;
    const colonIdx = norm.indexOf(":");
    if (colonIdx > 0) {
      const prefixWildcard = `${norm.slice(0, colonIdx)}:*`;
      if (seen.has(prefixWildcard)) return true;
    }
    return false;
  }

  return {
    raw,
    tokens,
    invalidTokens,
    valid: invalidTokens.length === 0,
    uiCapabilities,
    toolCapabilities,
    allows
  };
}

/**
 * Headless/fallback ElementInternals implementation matching formAssociated + ARIA surface.
 * @param {any} host
 */
export function createElementInternalsShim(host) {
  /** @type {string | null} */
  let formValue = null;
  let validity = {
    valueMissing: false,
    typeMismatch: false,
    patternMismatch: false,
    tooLong: false,
    tooShort: false,
    rangeUnderflow: false,
    rangeOverflow: false,
    stepMismatch: false,
    badInput: false,
    customError: false,
    valid: true
  };
  let validationMessage = "";
  const states = new Set();

  return {
    isShim: true,
    shadowRoot: host?.shadowRoot ?? null,
    form: host?.form ?? null,
    /** @type {string | null} */
    role: null,
    /** @type {string | null} */
    ariaLabel: null,
    /** @type {string | null} */
    ariaLive: null,
    states,
    /** @param {any} value */
    setFormValue(value) {
      formValue = value === undefined ? null : String(value);
    },
    getFormValue() {
      return formValue;
    },
    /**
     * @param {Record<string, boolean>} [flags]
     * @param {string} [message]
     */
    setValidity(flags = {}, message = "") {
      const next = {
        valueMissing: Boolean(flags.valueMissing),
        typeMismatch: Boolean(flags.typeMismatch),
        patternMismatch: Boolean(flags.patternMismatch),
        tooLong: Boolean(flags.tooLong),
        tooShort: Boolean(flags.tooShort),
        rangeUnderflow: Boolean(flags.rangeUnderflow),
        rangeOverflow: Boolean(flags.rangeOverflow),
        stepMismatch: Boolean(flags.stepMismatch),
        badInput: Boolean(flags.badInput),
        customError: Boolean(flags.customError),
        valid: true
      };
      const hasError = Object.entries(next).some(([k, v]) => k !== "valid" && v === true);
      next.valid = !hasError;
      validity = next;
      validationMessage = hasError ? String(message || "Invalid element state") : "";
    },
    get validity() {
      return validity;
    },
    get validationMessage() {
      return validationMessage;
    },
    checkValidity() {
      return validity.valid;
    },
    reportValidity() {
      return validity.valid;
    }
  };
}

/**
 * Serializes a `<web-island>` capability and ARIA contract for cross-frame `postMessage`.
 * @param {Record<string, any>} state
 */
export function serializeFrameContract(state) {
  const parsed = parseCapabilityAllowlist(
    state.capabilitiesRaw ?? (Array.isArray(state.capabilities) ? state.capabilities.join(" ") : "")
  );
  return {
    type: "web-island:contract",
    version: 1,
    islandId: String(state.islandId || "island-default"),
    origin: String(state.origin || "null"),
    sandboxPolicy: String(state.sandboxPolicy || "allow-scripts"),
    capabilities: parsed.tokens,
    validCapabilities: parsed.valid,
    formValue: state.formValue ?? null,
    ariaState: {
      role: state.ariaState?.role || "region",
      ariaLabel: state.ariaState?.ariaLabel || "Web Island",
      states: Array.isArray(state.ariaState?.states) ? [...state.ariaState.states] : []
    },
    issuedAt: new Date().toISOString()
  };
}

/**
 * Verifies an incoming `postMessage` contract envelope against origin and expected schema.
 * @param {unknown} envelope
 * @param {string} expectedOrigin
 * @param {string} [expectedIslandId]
 */
export function verifyFrameContractMessage(envelope, expectedOrigin, expectedIslandId) {
  if (!envelope || typeof envelope !== "object") {
    return { valid: false, reason: "Envelope must be an object", contract: null };
  }
  const msg = /** @type {Record<string, any>} */ (envelope);
  if (msg.type !== "web-island:contract" || msg.version !== 1) {
    return { valid: false, reason: "Unexpected message type or version", contract: null };
  }
  if (typeof msg.origin !== "string" || msg.origin !== expectedOrigin) {
    return { valid: false, reason: `Untrusted origin "${String(msg.origin)}" (expected "${expectedOrigin}")`, contract: null };
  }
  if (expectedIslandId && msg.islandId !== expectedIslandId) {
    return { valid: false, reason: `Mismatched islandId "${String(msg.islandId)}"`, contract: null };
  }
  if (!Array.isArray(msg.capabilities)) {
    return { valid: false, reason: "Capabilities must be an array", contract: null };
  }
  return { valid: true, reason: "Verified", contract: msg };
}

/**
 * Defines `<web-island>` Custom Element v1 in browser DOM environments or returns
 * a headless test harness constructor in non-DOM environments.
 * @param {any} [env]
 */
export function defineWebIslandElement(env = globalThis) {
  const hasDom = Boolean(env?.HTMLElement && env?.customElements && env?.document);
  if (!hasDom) {
    return {
      mode: "headless-shim",
      tagName: "web-island",
      defined: false,
      /** @param {Record<string, any>} [attrs] */
      createInstance: (attrs = {}) => createHeadlessWebIsland(attrs)
    };
  }

  const existing = env.customElements.get("web-island");
  if (existing) {
    return {
      mode: "native-dom",
      tagName: "web-island",
      defined: true,
      ElementClass: existing
    };
  }

  const WEB_ISLAND_CSS = [
    ":host { display: block; border: 1px solid var(--hairline-strong, #cfc8b8); border-radius: 8px; background: var(--surface-subtle, #faf8f4); padding: 12px 14px; font-family: inherit; color: var(--ink, #161614); }",
    ".wi-head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; align-items: baseline; border-bottom: 1px solid var(--hairline, #e4dfd3); padding-bottom: 8px; margin-bottom: 10px; }",
    ".wi-title { font-family: ui-monospace, monospace; font-size: 12px; font-weight: 600; }",
    ".wi-meta { font-family: ui-monospace, monospace; font-size: 11px; color: var(--ink-muted, #57534e); }",
    ".wi-caps { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }",
    ".wi-chip { font-family: ui-monospace, monospace; font-size: 11px; padding: 2px 7px; border-radius: 4px; border: 1px solid var(--hairline-strong, #cfc8b8); background: var(--surface, #ffffff); color: var(--ink, #161614); }",
    ".wi-chip.bad { border-color: var(--danger, #991b1b); color: var(--danger, #991b1b); background: var(--danger-soft, #fef2f2); }",
    ".wi-frame { display: block; width: 100%; height: 76px; border: 1px solid var(--hairline-strong, #cfc8b8); border-radius: 6px; background: var(--surface, #ffffff); margin-bottom: 8px; }",
    ".wi-slot { font-size: 12.5px; color: var(--ink-muted, #57534e); }"
  ].join("\n");

  /** @type {any} */
  let sharedSheet = null;
  if (typeof env.CSSStyleSheet === "function") {
    try {
      const sheet = new env.CSSStyleSheet();
      if (typeof sheet.replaceSync === "function") {
        sheet.replaceSync(WEB_ISLAND_CSS);
        sharedSheet = sheet;
      }
    } catch {
      sharedSheet = null;
    }
  }

  class WebIslandElement extends env.HTMLElement {
    static formAssociated = true;
    static observedAttributes = ["capabilities", "island-id", "src", "sandbox-policy", "name"];

    constructor() {
      super();
      this._shadow = this.shadowRoot || this.attachShadow({ mode: "open" });
      this._hasNativeInternals = typeof this.attachInternals === "function";
      this._internals = this._hasNativeInternals ? this.attachInternals() : createElementInternalsShim(this);
      this._lastFormValue = null;
      this._adoptedStyleSheetsActive = false;
      this._shadowBuilt = false;
      /** @type {any} */
      this._titleEl = null;
      /** @type {any} */
      this._metaEl = null;
      /** @type {any} */
      this._capsRowEl = null;
      /** @type {any} */
      this._iframeEl = null;
      this._currentFrameSrc = "";
      this._onFrameLoad = () => {
        this._postContractToFrame();
      };
      this._applyAdoptedStyles();
      this._renderShadow();
      this._syncInternals();
    }

    connectedCallback() {
      this._renderShadow();
      this._syncInternals();
    }

    disconnectedCallback() {
      if (this._iframeEl && typeof this._iframeEl.removeEventListener === "function") {
        this._iframeEl.removeEventListener("load", this._onFrameLoad);
      }
    }

    attributeChangedCallback() {
      this._renderShadow();
      this._syncInternals();
    }

    getCapabilities() {
      return parseCapabilityAllowlist(this.getAttribute("capabilities") || "");
    }

    /** @param {string} capability */
    allows(capability) {
      return this.getCapabilities().allows(capability);
    }

    /** @param {string} [targetOrigin] */
    toFrameContract(targetOrigin) {
      const parsed = this.getCapabilities();
      const states = this._getStateList();
      return serializeFrameContract({
        islandId: this.getAttribute("island-id") || this.id || "web-island-1",
        origin: targetOrigin || env.location?.origin || "null",
        sandboxPolicy: this.getAttribute("sandbox-policy") || "allow-scripts",
        capabilitiesRaw: parsed.raw,
        formValue: this._lastFormValue,
        ariaState: {
          role: this._internals.role || "region",
          ariaLabel: this._internals.ariaLabel || "Web Island Container",
          states
        }
      });
    }

    getInternalsSnapshot() {
      const parsed = this.getCapabilities();
      return {
        hasNativeInternals: this._hasNativeInternals,
        formAssociated: WebIslandElement.formAssociated,
        role: this._internals.role ?? null,
        ariaLabel: this._internals.ariaLabel ?? null,
        validityValid: Boolean(this._internals.validity?.valid),
        validationMessage: this._internals.validationMessage || "",
        formValue: this._lastFormValue,
        capabilities: parsed.tokens,
        invalidCapabilities: parsed.invalidTokens,
        states: this._getStateList(),
        iframeMounted: Boolean(this._iframeEl),
        adoptedStyleSheetsActive: this._adoptedStyleSheetsActive
      };
    }

    _applyAdoptedStyles() {
      if (sharedSheet && this._shadow && "adoptedStyleSheets" in this._shadow) {
        try {
          this._shadow.adoptedStyleSheets = [sharedSheet];
          this._adoptedStyleSheetsActive = true;
        } catch {
          this._adoptedStyleSheetsActive = false;
        }
      }
    }

    _postContractToFrame() {
      if (!this._iframeEl || !this._iframeEl.contentWindow || typeof this._iframeEl.contentWindow.postMessage !== "function") {
        return;
      }
      try {
        this._iframeEl.contentWindow.postMessage(this.toFrameContract(env.location?.origin || "null"), "*");
      } catch {
        // Ignore cross-frame postMessage errors in headless mocks.
      }
    }

    _getStateList() {
      if (this._internals?.states && typeof this._internals.states[Symbol.iterator] === "function") {
        return Array.from(this._internals.states);
      }
      return [];
    }

    _syncInternals() {
      const parsed = this.getCapabilities();
      const islandId = this.getAttribute("island-id") || this.id || "web-island-1";
      const sandboxPolicy = this.getAttribute("sandbox-policy") || "allow-scripts";

      try {
        if ("role" in this._internals) {
          this._internals.role = "region";
        }
        if ("ariaLabel" in this._internals) {
          this._internals.ariaLabel = `Web Island ${islandId} (${parsed.tokens.length} capabilities)`;
        }
      } catch {
        // Ignore read-only ARIA properties in older engines.
      }

      if (this._internals?.states) {
        try {
          this._internals.states.delete("valid");
          this._internals.states.delete("invalid");
          this._internals.states.delete("restricted");
          this._internals.states.add(parsed.valid ? "valid" : "invalid");
          if (parsed.tokens.length === 0) {
            this._internals.states.add("restricted");
          }
        } catch {
          // CustomStateSet may not exist in older runtimes.
        }
      }

      const serialized = JSON.stringify({
        islandId,
        sandboxPolicy,
        capabilities: parsed.tokens
      });
      this._lastFormValue = serialized;

      if (typeof this._internals.setFormValue === "function") {
        this._internals.setFormValue(serialized);
      }
      if (typeof this._internals.setValidity === "function") {
        if (!parsed.valid) {
          this._internals.setValidity(
            { customError: true },
            `Invalid capability token(s): ${parsed.invalidTokens.join(", ")}`
          );
        } else {
          this._internals.setValidity({});
        }
      }
      this._postContractToFrame();
    }

    /** @param {any} doc */
    _ensureShadowDom(doc) {
      if (this._shadowBuilt) return;
      const head = doc.createElement("div");
      head.className = "wi-head";
      const title = doc.createElement("span");
      title.className = "wi-title";
      const meta = doc.createElement("span");
      meta.className = "wi-meta";
      head.append(title, meta);

      const capsRow = doc.createElement("div");
      capsRow.className = "wi-caps";

      const iframe = doc.createElement("iframe");
      iframe.className = "wi-frame";
      if (typeof iframe.setAttribute === "function") {
        iframe.setAttribute("sandbox", this.getAttribute("sandbox-policy") || "allow-scripts");
        iframe.setAttribute("title", "Web Island sandbox frame");
        iframe.setAttribute("referrerpolicy", "no-referrer");
      } else {
        iframe.sandbox = this.getAttribute("sandbox-policy") || "allow-scripts";
        iframe.title = "Web Island sandbox frame";
      }
      if (typeof iframe.addEventListener === "function") {
        iframe.addEventListener("load", this._onFrameLoad);
      }

      const slotWrap = doc.createElement("div");
      slotWrap.className = "wi-slot";
      const slot = doc.createElement("slot");
      slotWrap.append(slot);

      this._titleEl = title;
      this._metaEl = meta;
      this._capsRowEl = capsRow;
      this._iframeEl = iframe;
      this._shadowBuilt = true;
      this._shadow.replaceChildren(head, capsRow, iframe, slotWrap);
    }

    _renderShadow() {
      const doc = this.ownerDocument || env.document;
      if (!doc || !this._shadow) return;
      this._ensureShadowDom(doc);

      const parsed = this.getCapabilities();
      const islandId = this.getAttribute("island-id") || this.id || "web-island-1";
      const sandboxPolicy = this.getAttribute("sandbox-policy") || "allow-scripts";
      const desiredSrc = this.getAttribute("src") || "/island-frame";

      if (this._titleEl) {
        this._titleEl.textContent = `<web-island island-id="${islandId}">`;
      }
      if (this._metaEl) {
        this._metaEl.textContent = `sandbox="${sandboxPolicy}" | iframe | ${parsed.valid ? "valid" : "invalid"}`;
      }

      if (this._iframeEl) {
        if (typeof this._iframeEl.setAttribute === "function") {
          this._iframeEl.setAttribute("sandbox", sandboxPolicy);
        } else {
          this._iframeEl.sandbox = sandboxPolicy;
        }
        if (this._currentFrameSrc !== desiredSrc) {
          this._currentFrameSrc = desiredSrc;
          if (typeof this._iframeEl.setAttribute === "function") {
            this._iframeEl.setAttribute("src", desiredSrc);
          } else {
            this._iframeEl.src = desiredSrc;
          }
        }
      }

      if (this._capsRowEl) {
        const chips = [];
        if (parsed.tokens.length === 0 && parsed.invalidTokens.length === 0) {
          const emptyChip = doc.createElement("span");
          emptyChip.className = "wi-chip";
          emptyChip.textContent = "capabilities: none (fail-closed)";
          chips.push(emptyChip);
        } else {
          for (const token of parsed.tokens) {
            const chip = doc.createElement("span");
            chip.className = "wi-chip";
            chip.textContent = token;
            chips.push(chip);
          }
          for (const bad of parsed.invalidTokens) {
            const chip = doc.createElement("span");
            chip.className = "wi-chip bad";
            chip.textContent = `invalid:${bad}`;
            chips.push(chip);
          }
        }
        if (typeof this._capsRowEl.replaceChildren === "function") {
          this._capsRowEl.replaceChildren(...chips);
        } else {
          this._capsRowEl.children = chips;
        }
      }
    }
  }

  env.customElements.define("web-island", WebIslandElement);
  return {
    mode: "native-dom",
    tagName: "web-island",
    defined: true,
    ElementClass: WebIslandElement
  };
}

/**
 * Headless `<web-island>` model used in Node tests and non-DOM runtimes.
 * @param {{ islandId?: string, capabilities?: string, sandboxPolicy?: string, origin?: string }} [options]
 */
export function createHeadlessWebIsland(options = {}) {
  const attrs = new Map([
    ["island-id", options.islandId || "island-headless-1"],
    ["capabilities", options.capabilities ?? "theme resize tool:search"],
    ["sandbox-policy", options.sandboxPolicy || "allow-scripts"]
  ]);
  const internals = createElementInternalsShim({});

  function sync() {
    const parsed = parseCapabilityAllowlist(attrs.get("capabilities") || "");
    internals.role = "region";
    internals.ariaLabel = `Web Island ${attrs.get("island-id")} (${parsed.tokens.length} capabilities)`;
    internals.states.clear();
    internals.states.add(parsed.valid ? "valid" : "invalid");
    if (parsed.tokens.length === 0) {
      internals.states.add("restricted");
    }
    const payload = JSON.stringify({
      islandId: attrs.get("island-id"),
      sandboxPolicy: attrs.get("sandbox-policy"),
      capabilities: parsed.tokens
    });
    internals.setFormValue(payload);
    if (!parsed.valid) {
      internals.setValidity({ customError: true }, `Invalid capability token(s): ${parsed.invalidTokens.join(", ")}`);
    } else {
      internals.setValidity({});
    }
  }

  sync();

  return {
    tagName: "WEB-ISLAND",
    formAssociated: true,
    /**
     * @param {string} name
     * @param {string} value
     */
    setAttribute(name, value) {
      attrs.set(name, String(value));
      sync();
    },
    /** @param {string} name */
    getAttribute(name) {
      return attrs.get(name) ?? null;
    },
    getCapabilities() {
      return parseCapabilityAllowlist(attrs.get("capabilities") || "");
    },
    /** @param {string} cap */
    allows(cap) {
      return parseCapabilityAllowlist(attrs.get("capabilities") || "").allows(cap);
    },
    /** @param {string} [targetOrigin] */
    toFrameContract(targetOrigin) {
      return serializeFrameContract({
        islandId: attrs.get("island-id"),
        origin: targetOrigin || options.origin || "https://localhost",
        sandboxPolicy: attrs.get("sandbox-policy"),
        capabilitiesRaw: attrs.get("capabilities") || "",
        formValue: internals.getFormValue(),
        ariaState: {
          role: internals.role,
          ariaLabel: internals.ariaLabel,
          states: Array.from(internals.states)
        }
      });
    },
    getInternalsSnapshot() {
      const parsed = parseCapabilityAllowlist(attrs.get("capabilities") || "");
      return {
        hasNativeInternals: false,
        formAssociated: true,
        role: internals.role,
        ariaLabel: internals.ariaLabel,
        validityValid: internals.validity.valid,
        validationMessage: internals.validationMessage,
        formValue: internals.getFormValue(),
        capabilities: parsed.tokens,
        invalidCapabilities: parsed.invalidTokens,
        states: Array.from(internals.states)
      };
    }
  };
}
