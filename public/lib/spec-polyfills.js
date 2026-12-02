// Barrel module re-exporting modular Web + AI spec polyfills and conformance runner.
export { SPEC_PROPOSALS } from "./spec-metadata.js";
export {
  SchemaValidationError,
  createModelContextPolyfill,
  installModelContextPolyfill,
  validateJsonSchema
} from "./model-context.js";
export {
  createElementInternalsShim,
  createHeadlessWebIsland,
  defineWebIslandElement,
  parseCapabilityAllowlist,
  serializeFrameContract,
  verifyFrameContractMessage
} from "./web-island.js";
export {
  createEgressGuard,
  evaluateEgressRequest,
  parseConnectionAllowlistHeader,
  parseCspConnectSrc
} from "./egress-guard.js";
export { runSpecConformanceSuite } from "./conformance-runner.js";
