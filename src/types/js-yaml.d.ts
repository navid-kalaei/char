// Minimal ambient declaration for the subset of js-yaml we use (yaml.load +
// yaml.dump). js-yaml ships no bundled types and @types/js-yaml isn't a direct
// dependency; this covers the call sites in lib/billing/loob-catalog (parsing
// the config, and dumping it back on admin edits).
declare module "js-yaml" {
  export interface LoadOptions {
    filename?: string;
    json?: boolean;
  }
  export interface DumpOptions {
    lineWidth?: number;
    noRefs?: boolean;
    indent?: number;
    sortKeys?: boolean;
  }
  export class YAMLException extends Error {}
  export function load(input: string, options?: LoadOptions): unknown;
  export function dump(obj: unknown, options?: DumpOptions): string;
  const _default: {
    load: typeof load;
    dump: typeof dump;
    YAMLException: typeof YAMLException;
  };
  export default _default;
}
