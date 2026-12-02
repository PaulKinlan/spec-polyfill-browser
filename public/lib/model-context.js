// WebMCP navigator.modelContext polyfill and Draft 2020-12 JSON Schema validator.
import { nowMs, safeMark, safeMeasure, structuredCloneSafe } from "./spec-metadata.js";

const TOOL_NAME_RE = /^[a-zA-Z0-9_.:-]+$/;

export class SchemaValidationError extends Error {
  /**
   * @param {string} message
   * @param {string[]} [errors]
   */
  constructor(message, errors = []) {
    super(message);
    this.name = "SchemaValidationError";
    this.code = "INVALID_TOOL_INPUT";
    this.errors = errors;
  }
}

/**
 * Validates a value against a subset of JSON Schema Draft 2020-12 used by WebMCP tools.
 * @param {unknown} value
 * @param {Record<string, any> | undefined} schema
 * @param {string} [path]
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateJsonSchema(value, schema, path = "$") {
  /** @type {string[]} */
  const errors = [];
  if (!schema || typeof schema !== "object") {
    return { valid: true, errors };
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${path}: value must be one of ${JSON.stringify(schema.enum)}`);
  }

  if (schema.type) {
    const typeOk = checkJsonType(value, schema.type);
    if (!typeOk) {
      errors.push(`${path}: expected type "${schema.type}", received ${describeType(value)}`);
      return { valid: false, errors };
    }
  }

  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      errors.push(`${path}: string length ${value.length} is less than minLength ${schema.minLength}`);
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      errors.push(`${path}: string length ${value.length} exceeds maxLength ${schema.maxLength}`);
    }
    if (typeof schema.pattern === "string") {
      const re = new RegExp(schema.pattern);
      if (!re.test(value)) {
        errors.push(`${path}: string does not match pattern ${schema.pattern}`);
      }
    }
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      errors.push(`${path}: number ${value} is less than minimum ${schema.minimum}`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      errors.push(`${path}: number ${value} exceeds maximum ${schema.maximum}`);
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push(`${path}: array length ${value.length} is less than minItems ${schema.minItems}`);
    }
    if (schema.items && typeof schema.items === "object") {
      for (let i = 0; i < value.length; i += 1) {
        const nested = validateJsonSchema(value[i], schema.items, `${path}[${i}]`);
        errors.push(...nested.errors);
      }
    }
  }

  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const obj = /** @type {Record<string, unknown>} */ (value);
    const props = schema.properties && typeof schema.properties === "object" ? schema.properties : {};

    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(obj, reqKey) || obj[reqKey] === undefined) {
          errors.push(`${path}.${reqKey}: required property is missing`);
        }
      }
    }

    for (const [key, propSchema] of Object.entries(props)) {
      if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined) {
        const nested = validateJsonSchema(obj[key], propSchema, `${path}.${key}`);
        errors.push(...nested.errors);
      }
    }

    if (schema.additionalProperties === false) {
      for (const key of Object.keys(obj)) {
        if (!Object.prototype.hasOwnProperty.call(props, key)) {
          errors.push(`${path}.${key}: unexpected additional property`);
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

/** @param {unknown} value */
function describeType(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/**
 * @param {unknown} value
 * @param {string} expectedType
 */
function checkJsonType(value, expectedType) {
  switch (expectedType) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value);
    case "null":
      return value === null;
    default:
      return true;
  }
}

/**
 * Validates a WebMCP tool definition before registration.
 * @param {any} definition
 */
function assertValidToolDefinition(definition) {
  if (!definition || typeof definition !== "object") {
    throw new TypeError("Tool definition must be an object.");
  }
  if (typeof definition.name !== "string" || !TOOL_NAME_RE.test(definition.name)) {
    throw new TypeError(`Invalid tool name "${String(definition.name)}".`);
  }
  if (typeof definition.description !== "string" || definition.description.trim().length === 0) {
    throw new TypeError(`Tool "${definition.name}" requires a non-empty description.`);
  }
  if (typeof definition.execute !== "function") {
    throw new TypeError(`Tool "${definition.name}" requires an execute function.`);
  }
  if (definition.inputSchema !== undefined) {
    if (typeof definition.inputSchema !== "object" || definition.inputSchema === null) {
      throw new TypeError(`Tool "${definition.name}" inputSchema must be an object.`);
    }
    if (definition.inputSchema.type && definition.inputSchema.type !== "object") {
      throw new TypeError(`Tool "${definition.name}" root inputSchema.type must be "object".`);
    }
  }
}

/**
 * Creates a deterministic WebMCP `navigator.modelContext` polyfill registry.
 * @param {{ performance?: any }} [config]
 */
export function createModelContextPolyfill(config = {}) {
  const perf = config.performance || globalThis.performance;
  /** @type {Map<string, { definition: any, cleanupSignal: (() => void) | null }>} */
  const registry = new Map();

  /** @param {string} name */
  function unregisterTool(name) {
    const entry = registry.get(name);
    if (!entry) return false;
    if (entry.cleanupSignal) {
      entry.cleanupSignal();
    }
    registry.delete(name);
    safeMark(perf, `webmcp:unregister:${name}`);
    return true;
  }

  /**
   * @param {any} definition
   * @param {{ signal?: AbortSignal }} [options]
   */
  function registerTool(definition, options = {}) {
    assertValidToolDefinition(definition);
    const signal = options?.signal;
    if (signal && signal.aborted) {
      return { registered: false, aborted: true, name: definition.name };
    }
    if (registry.has(definition.name)) {
      throw new Error(`Tool "${definition.name}" is already registered.`);
    }

    let cleanupSignal = null;
    if (signal && typeof signal.addEventListener === "function") {
      const onAbort = () => {
        unregisterTool(definition.name);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      cleanupSignal = () => {
        if (typeof signal.removeEventListener === "function") {
          signal.removeEventListener("abort", onAbort);
        }
      };
    }

    const normalized = {
      name: definition.name,
      description: definition.description.trim(),
      inputSchema: definition.inputSchema ? structuredCloneSafe(definition.inputSchema) : { type: "object", properties: {} },
      annotations: definition.annotations ? structuredCloneSafe(definition.annotations) : undefined,
      execute: definition.execute
    };

    registry.set(definition.name, { definition: normalized, cleanupSignal });
    safeMark(perf, `webmcp:register:${definition.name}`);
    return { registered: true, aborted: false, name: definition.name };
  }

  function clearContext() {
    const count = registry.size;
    for (const name of Array.from(registry.keys())) {
      unregisterTool(name);
    }
    safeMark(perf, "webmcp:clearContext");
    return { cleared: count };
  }

  /** @param {{ tools?: any[] }} [context] */
  function provideContext(context = {}) {
    const tools = Array.isArray(context?.tools) ? context.tools : [];
    const seen = new Set();
    for (const tool of tools) {
      assertValidToolDefinition(tool);
      if (seen.has(tool.name)) {
        throw new Error(`Duplicate tool "${tool.name}" in provideContext() batch.`);
      }
      seen.add(tool.name);
    }
    clearContext();
    for (const tool of tools) {
      registerTool(tool);
    }
    safeMark(perf, "webmcp:provideContext");
    return { count: registry.size, tools: listTools() };
  }

  function listTools() {
    return Array.from(registry.values()).map(({ definition }) => ({
      name: definition.name,
      description: definition.description,
      inputSchema: structuredCloneSafe(definition.inputSchema),
      ...(definition.annotations ? { annotations: structuredCloneSafe(definition.annotations) } : {})
    }));
  }

  /** @param {string} name */
  function hasTool(name) {
    return registry.has(name);
  }

  /**
   * @param {string} name
   * @param {Record<string, unknown>} [input]
   */
  async function executeTool(name, input = {}) {
    const entry = registry.get(name);
    if (!entry) {
      throw new Error(`Unknown modelContext tool "${name}".`);
    }
    const validation = validateJsonSchema(input, entry.definition.inputSchema, "$");
    if (!validation.valid) {
      throw new SchemaValidationError(
        `Invalid arguments for tool "${name}": ${validation.errors.join("; ")}`,
        validation.errors
      );
    }

    const startMark = `webmcp:exec:start:${name}`;
    const endMark = `webmcp:exec:end:${name}`;
    const measureName = `webmcp:exec:${name}`;
    const t0 = nowMs(perf);
    safeMark(perf, startMark);
    const output = await entry.definition.execute(structuredCloneSafe(input), { toolName: name });
    safeMark(perf, endMark);
    const measured = safeMeasure(perf, measureName, startMark, endMark);
    const durationMs = measured !== null ? measured : Math.max(0, nowMs(perf) - t0);

    return {
      toolName: name,
      output,
      durationMs
    };
  }

  return {
    isPolyfill: true,
    registerTool,
    unregisterTool,
    provideContext,
    clearContext,
    listTools,
    hasTool,
    executeTool,
    callTool: executeTool
  };
}

/**
 * Installs the WebMCP polyfill on a navigator-like object if native `modelContext`
 * is missing or incomplete. Distinguishes native surfaces from an installed polyfill.
 * @param {any} targetNavigator
 * @param {{ performance?: any }} [config]
 */
export function installModelContextPolyfill(targetNavigator, config = {}) {
  const existing = targetNavigator?.modelContext;
  if (existing && typeof existing.registerTool === "function") {
    return {
      mode: existing.isPolyfill ? "polyfill" : "native",
      installed: false,
      api: existing
    };
  }
  const polyfill = createModelContextPolyfill(config);
  if (targetNavigator && typeof targetNavigator === "object") {
    try {
      Object.defineProperty(targetNavigator, "modelContext", {
        value: polyfill,
        configurable: true,
        enumerable: true,
        writable: true
      });
    } catch {
      targetNavigator.modelContext = polyfill;
    }
  }
  return {
    mode: "polyfill",
    installed: true,
    api: polyfill
  };
}
