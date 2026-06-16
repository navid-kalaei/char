// Minimal ambient declaration for the subset of js-yaml we use (yaml.load).
// js-yaml ships no bundled types and @types/js-yaml isn't a direct dependency;
// this covers the one call site (lib/billing/loob-catalog parsing the config).
declare module "js-yaml" {
  export interface LoadOptions {
    filename?: string;
    json?: boolean;
  }
  export class YAMLException extends Error {}
  export function load(input: string, options?: LoadOptions): unknown;
  const _default: { load: typeof load; YAMLException: typeof YAMLException };
  export default _default;
}
