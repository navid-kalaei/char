// Registers the TS resolve hook (ts-resolve-hook.mjs) on the main thread so a
// `node --import ./scripts/ts-register.mjs foo.ts` run can import app TS modules
// with extensionless relative specifiers. See ts-resolve-hook.mjs.
import { register } from "node:module";
register("./ts-resolve-hook.mjs", import.meta.url);
