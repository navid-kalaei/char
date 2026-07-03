// Inference module barrel. `@/lib/inference` keeps resolving to the same public
// API it did when this was a single file — provider generate calls + model
// listing. The SSE-consumer half (protocol/sse/pump) is imported via its own
// subpaths (`@/lib/inference/protocol` is client-safe; see that file).

export {
  streamNativeGenerate,
  nonStreamNativeGenerate,
  structuredGenerate,
  nativeListModels,
} from "./provider";
export type { StructuredGenerateResult } from "./provider";
