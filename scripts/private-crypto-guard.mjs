// Static guard for private (zero-access) chats' "the server cannot read it"
// promise (docs/roadmap/engineering/private-encrypted-chats.md §5.1, §7.1).
//
//   npm run test:private-crypto-guard
//
// No DB, no server. Parses src/**/*.ts(x) with the TypeScript parser (AST, so
// comments and strings never fool it) and fails with file:line when:
//
//  R1  A REQUEST/WIRE SCHEMA NAMES A SECRET. A property whose name CONTAINS
//      passphrase / recoveryKey / masterKey / privateKey / kek / dek (substring,
//      case-insensitive, camel or snake — compared with `_`/`-` stripped, so
//      newPassphrase, passphraseHash, masterKeyB64, rawDek, recoveryKeyHint all
//      trip it) and is not on the commented WIRE_NAME_ALLOW list (the WRAPPED
//      forms wrappedMasterKey / recoveryWrappedMasterKey / wrappedDek and their
//      column names) is declared in:
//        - the object literal handed to z.object / z.strictObject /
//          z.looseObject / .extend / .safeExtend,
//        - a TypeScript interface / type alias whose NAME contains
//          Body | Schema | Request | Payload (its members),
//        - an object literal that is the argument of JSON.stringify(...) or of
//          apiSend(...)/fetch(...)'s init `body:` when that body is itself a
//          literal (shorthand `{ passphrase }` included).
//      DOES NOT CATCH: a shape built in a variable and passed later
//      (`const s = { passphrase: ... }; z.object(s)`), a body assembled with
//      spread/computed keys, `JSON.stringify(someVariable)`, or a secret sent
//      under a different name. Local variables / params / React props named
//      passphrase are deliberately NOT flagged (the crypto module and setup UI
//      hold them legitimately). A false positive needs an entry in
//      R1_ALLOW below with a reason.
//
//  R2  A SERVER MODULE REACHES THE CLIENT CRYPTO. The "client crypto" is
//      @/lib/private-chat/{crypto,key-session,recovery-key}. Server ENTRY
//      POINTS are: every file under src/app/api/** and every route.ts(x)
//      (walked through EVERYTHING they import, "use client" or not), plus every
//      page / layout / template / default / loading / error / not-found /
//      opengraph-image / sitemap / robots file under src/app, src/proxy.ts and
//      src/instrumentation*.ts that lacks a "use client" directive (walked
//      through modules that lack the directive; a "use client" file is the RSC
//      boundary, so crypto behind one is the browser's and is not followed).
//      Any walk that reaches a client crypto module fails, with the chain.
//      Additionally every OTHER src file with no "use client" directive that
//      directly imports a client crypto module fails (it would ship to the
//      server the moment a server component imports it) — only the three
//      crypto modules themselves and tests are exempt (src/lib/hooks and the
//      rest of src/lib/private-chat are NOT). `import type` / `export type`
//      edges are erased by the compiler and ignored.
//      DOES NOT CATCH: crypto reached only via a dynamic `import(variable)` or
//      a specifier the resolver cannot see (non-@/, non-relative); a server
//      entry that imports a "use client" module which re-exports crypto's
//      behaviour through a server-callable function (the boundary is trusted).
//
//  R3  THE SERVER CAN DECRYPT. In every src file except the three client crypto
//      modules (crypto.ts, key-session.ts, recovery-key.ts) and tests, no single file
//      both (a) calls a decrypt primitive (`.decrypt(` / `.unwrapKey(` on
//      anything, or createDecipheriv) and (b) refers to the v2 envelope (the
//      string "enc:v2:", the identifier ENVELOPE_PREFIX, or an import of
//      @/lib/private-chat/envelope). The older server boxes (secret-box
//      `enc:v1:`, evidence-box) decrypt but never name v2, so they pass.
//      envelope.ts and user-crypto-schema.ts (which the SERVER imports) are
//      therefore scanned like any other file.
//      DOES NOT CATCH: decrypt in file X + envelope handling in file Y
//      (two files), or a decrypt that builds the prefix from pieces.
//
// SELF-TEST (always run first): each rule is run against a tiny synthetic tree
// in a temp dir — a clean tree must pass and a tree with exactly that rule's
// violation must FAIL with that rule's id. A guard that cannot go red is
// worthless; if a rule stops firing, this script fails before it scans src/.
//   node scripts/private-crypto-guard.mjs --self-test   (self-test only, verbose)

import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";

const REPO = path.resolve(import.meta.dirname, "..");

const SECRET_SUBSTRINGS = ["passphrase", "recoverykey", "masterkey", "privatekey", "kek", "dek"];
const norm = (n) => n.toLowerCase().replace(/[_-]/g, "");
/** Names that contain a secret substring but are NOT secrets. Normalised (lower, no _/-). */
const WIRE_NAME_ALLOW = new Set([
  "wrappedmasterkey", // the master key sealed by the passphrase-derived key — safe for the server to hold
  "recoverywrappedmasterkey", // the same master key sealed by the recovery-key-derived key
  "wrappeddek", // a chat key sealed by the master key
  // (authProof / currentProof / recoveryAuthProof are proofs of knowledge, not keys: they contain none of the substrings.)
]);
const isSecretName = (n) => {
  const k = norm(n);
  return !WIRE_NAME_ALLOW.has(k) && SECRET_SUBSTRINGS.some((x) => k.includes(x));
};
const WIRE_TYPE_NAME = /Body|Schema|Request|Payload/;
const ZOD_OBJECT_CALLEE = /^(z|zod)\.(object|strictObject|looseObject)$/;
const EXTEND_NAMES = new Set(["extend", "safeExtend"]);
const CLIENT_CRYPTO = ["@/lib/private-chat/crypto", "@/lib/private-chat/key-session", "@/lib/private-chat/recovery-key"];

/** Scoped exceptions to R1: { file: "src/…", key: "name", reason }. Empty on purpose. */
const R1_ALLOW = [];

// ── file helpers ────────────────────────────────────────────────────────────
function walk(dir, out = []) {
  for (const e of readdirSync(dir)) {
    if (e === "node_modules" || e.startsWith(".")) continue;
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e) && !e.endsWith(".d.ts")) out.push(p);
  }
  return out;
}
const isTest = (f) => /\.test\.tsx?$/.test(f);

function loadTree(root) {
  const files = new Map(); // rel path → { sf, text, useClient }
  const srcDir = path.join(root, "src");
  try {
    statSync(srcDir);
  } catch {
    return files;
  }
  for (const abs of walk(srcDir)) {
    const rel = path.relative(root, abs).split(path.sep).join("/");
    const text = readFileSync(abs, "utf8");
    const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, rel.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    files.set(rel, { sf, text, useClient: hasUseClient(sf) });
  }
  return files;
}
function hasUseClient(sf) {
  for (const st of sf.statements) {
    if (ts.isExpressionStatement(st) && ts.isStringLiteral(st.expression)) {
      if (st.expression.text === "use client") return true;
      continue; // other directives ("use server") may precede
    }
    break;
  }
  return false;
}
const loc = (sf, node) => {
  const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  return `${sf.fileName}:${line + 1}:${character + 1}`;
};

// ── R1 ──────────────────────────────────────────────────────────────────────
const propName = (p) => {
  if (ts.isShorthandPropertyAssignment(p)) return p.name.text;
  if (!p.name) return null;
  if (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) || ts.isNoSubstitutionTemplateLiteral(p.name)) return p.name.text;
  return null;
};
// Whitespace- and comment-free: the formatter breaks long chains as `z\n  .object(`,
// and a callee matched with its line break in it matches nothing (this hole
// was found by mutating a real multi-line schema — the fixtures were all one-liners).
const calleeText = (call) =>
  call.expression
    .getText()
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "")
    .replace(/\s+/g, "");

function scanR1(files) {
  const v = [];
  const flag = (sf, node, name, where) => {
    if (!isSecretName(name)) return;
    if (R1_ALLOW.some((a) => a.file === sf.fileName && norm(a.key) === norm(name))) return;
    v.push({ rule: "R1", at: loc(sf, node), msg: `request/wire shape names a secret field "${name}" (${where}). Only the wrapped forms on WIRE_NAME_ALLOW (wrappedMasterKey, recoveryWrappedMasterKey, wrappedDek) may cross the wire.` });
  };
  const objectKeys = (sf, obj, where) => {
    for (const p of obj.properties) {
      const n = propName(p);
      if (n) flag(sf, p, n, where);
    }
  };
  for (const { sf } of files.values()) {
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const callee = calleeText(node);
        const isZodObject = ZOD_OBJECT_CALLEE.test(callee);
        const isExtend = ts.isPropertyAccessExpression(node.expression) && EXTEND_NAMES.has(node.expression.name.text);
        if (isZodObject || isExtend) {
          const arg = node.arguments[0];
          if (arg && ts.isObjectLiteralExpression(arg)) objectKeys(sf, arg, isZodObject ? "zod object" : "zod .extend");
        }
        if (callee === "JSON.stringify") {
          const arg = node.arguments[0];
          if (arg && ts.isObjectLiteralExpression(arg)) objectKeys(sf, arg, "JSON.stringify body");
        }
        if (callee === "apiSend") {
          // apiSend(url, method, body, …): any literal argument is a request body.
          for (const a of node.arguments) if (ts.isObjectLiteralExpression(a)) objectKeys(sf, a, "apiSend body");
        }
        if (callee === "fetch") {
          const init = node.arguments[1];
          if (init && ts.isObjectLiteralExpression(init)) {
            for (const p of init.properties) {
              if (ts.isPropertyAssignment(p) && propName(p) === "body" && ts.isObjectLiteralExpression(p.initializer)) objectKeys(sf, p.initializer, "fetch body");
            }
          }
        }
      }
      if ((ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) && WIRE_TYPE_NAME.test(node.name.text)) {
        const members = ts.isInterfaceDeclaration(node) ? node.members : ts.isTypeLiteralNode(node.type) ? node.type.members : [];
        for (const m of members) {
          const n = m.name && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name)) ? m.name.text : null;
          if (n) flag(sf, m, n, `type ${node.name.text}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return v;
}

// ── R2 ──────────────────────────────────────────────────────────────────────
function importsOf(sf) {
  const out = []; // { spec, node }
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const c = node.importClause;
      const typeOnly = c?.isTypeOnly || (c && !c.name && c.namedBindings && ts.isNamedImports(c.namedBindings) && c.namedBindings.elements.length > 0 && c.namedBindings.elements.every((e) => e.isTypeOnly));
      if (!typeOnly) out.push({ spec: node.moduleSpecifier.text, node });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!node.isTypeOnly) out.push({ spec: node.moduleSpecifier.text, node });
    } else if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0]) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
      out.push({ spec: node.arguments[0].text, node });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}
function resolveSpec(files, fromRel, spec) {
  let base;
  if (spec.startsWith("@/")) base = "src/" + spec.slice(2);
  else if (spec.startsWith(".")) base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
  else return null;
  for (const cand of [base + ".ts", base + ".tsx", base + "/index.ts", base + "/index.tsx", base]) if (files.has(cand)) return cand;
  return null;
}
const CLIENT_CRYPTO_FILES = CLIENT_CRYPTO.map((s) => "src/" + s.slice(2) + ".ts");

const SERVER_ENTRY_BASENAME = /^(page|layout|template|default|loading|error|global-error|not-found|opengraph-image|twitter-image|icon|apple-icon|sitemap|robots|manifest)\.tsx?$/;

function scanR2(files) {
  const v = [];
  const edges = new Map();
  for (const [rel, f] of files) {
    edges.set(rel, importsOf(f.sf).map((i) => ({ ...i, target: resolveSpec(files, rel, i.spec) })));
  }
  const isCryptoSpec = (e) => CLIENT_CRYPTO_FILES.includes(e.target ?? "") || CLIENT_CRYPTO.includes(e.spec);
  const isRoute = (rel) => rel.startsWith("src/app/") && (rel.startsWith("src/app/api/") || /\/route\.tsx?$/.test(rel));
  const isPageEntry = (rel) => rel.startsWith("src/app/") && SERVER_ENTRY_BASENAME.test(path.posix.basename(rel));
  const isProcessEntry = (rel) => rel === "src/proxy.ts" || /^src\/(instrumentation[^/]*|middleware)\.ts$/.test(rel);
  const seenReports = new Set();
  const report = (root, cur, e, chain) => {
    const key = `${root}|${cur}|${e.spec}`;
    if (seenReports.has(key)) return;
    seenReports.add(key);
    v.push({ rule: "R2", at: loc(files.get(cur).sf, e.node), msg: `server entry ${root} reaches the client crypto ${e.spec} via ${[...chain, e.spec].join(" -> ")}` });
  };
  // (a) server entry points: transitive walk. Routes follow everything; pages/layouts/process
  // entries stop at a "use client" file (the RSC boundary).
  for (const [root, f] of files) {
    const route = isRoute(root);
    if (isTest(root) || !(route || ((isPageEntry(root) || isProcessEntry(root)) && !f.useClient))) continue;
    const seen = new Set([root]);
    const queue = [[root, [root]]];
    while (queue.length) {
      const [cur, chain] = queue.shift();
      for (const e of edges.get(cur) ?? []) {
        if (isCryptoSpec(e)) {
          report(root, cur, e, chain);
          continue;
        }
        if (!e.target || seen.has(e.target) || isTest(e.target)) continue;
        if (!route && files.get(e.target).useClient) continue; // RSC boundary
        seen.add(e.target);
        queue.push([e.target, [...chain, e.target]]);
      }
    }
  }
  // (b) every other non-"use client" src file: DIRECT imports. Exempt: the crypto modules
  // themselves (and tests). src/lib/hooks and the rest of src/lib/private-chat are not.
  for (const [rel, f] of files) {
    if (isRoute(rel) || isTest(rel) || f.useClient || CLIENT_CRYPTO_FILES.includes(rel)) continue;
    for (const e of edges.get(rel) ?? []) {
      if (isCryptoSpec(e)) v.push({ rule: "R2", at: loc(f.sf, e.node), msg: `${rel} has no "use client" directive yet imports the client crypto ${e.spec} — declare "use client" so a server component cannot pull it in` });
    }
  }
  return v;
}

// ── R3 ──────────────────────────────────────────────────────────────────────
function scanR3(files) {
  const v = [];
  for (const [rel, { sf }] of files) {
    if (CLIENT_CRYPTO_FILES.includes(rel) || isTest(rel)) continue;
    let decrypt = null;
    let envelope = null;
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const ex = node.expression;
        const name = ts.isPropertyAccessExpression(ex) ? ex.name.text : ts.isIdentifier(ex) ? ex.text : "";
        if (name === "decrypt" || name === "unwrapKey" || name === "createDecipheriv") decrypt ??= node;
      }
      if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && node.text.includes("enc:v2:")) envelope ??= node;
      if (ts.isIdentifier(node) && node.text === "ENVELOPE_PREFIX") envelope ??= node;
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === "@/lib/private-chat/envelope") envelope ??= node;
      ts.forEachChild(node, visit);
    };
    visit(sf);
    if (decrypt && envelope) {
      v.push({ rule: "R3", at: loc(sf, decrypt), msg: `${rel} decrypts (${decrypt.expression.getText()}) AND handles the v2 envelope (${loc(sf, envelope)}) — the server must never be able to open an enc:v2: value` });
    }
  }
  return v;
}

const scanAll = (root) => {
  const files = loadTree(root);
  return { n: files.size, violations: [...scanR1(files), ...scanR2(files), ...scanR3(files)] };
};

// ── self-test ───────────────────────────────────────────────────────────────
const CLEAN = {
  "src/lib/private-chat/crypto.ts": `export async function openText() { return crypto.subtle.decrypt({}, {} as never, new Uint8Array()); }\nexport const x = 1;`,
  "src/lib/private-chat/envelope.ts": `export const ENVELOPE_PREFIX = "enc:v2:";`,
  "src/lib/private-chat/user-crypto-schema.ts": `import { z } from "zod";\nexport const S = z.object({ wrappedMasterKey: z.string(), wrappedDek: z.string(), recoveryWrappedMasterKey: z.string(), authProof: z.string(), currentProof: z.string(), recoveryAuthProof: z.string() });`,
  // a page behind a "use client" boundary may reach the crypto — that is the browser's
  "src/app/ok/page.tsx": `import { Form } from "@/components/form";\nexport default function P() { return Form; }`,
  "src/components/form.tsx": `"use client";\nimport { openText } from "@/lib/private-chat/crypto";\nexport const Form = openText;`,
  "src/lib/crypto/secret-box.ts": `import { createDecipheriv } from "crypto";\nexport const P = "enc:v1:"; export const d = createDecipheriv;`,
  "src/app/api/ok/route.ts": `import { S } from "@/lib/private-chat/user-crypto-schema";\nexport const GET = () => S;`,
  "src/components/ui.tsx": `"use client";\nimport { openText } from "@/lib/private-chat/crypto";\nexport function F(props: { passphrase: string }) { const passphrase = props.passphrase; return openText && passphrase; }`,
};
const CASES = [
  {
    rule: "R1",
    what: "a zod request schema with a `passphrase` field",
    files: { "src/app/api/bad/route.ts": `import { z } from "zod";\nexport const Body = z.object({ passphrase: z.string() });` },
  },
  {
    rule: "R1",
    what: "a *Request interface with a `recovery_key` member",
    files: { "src/lib/x.ts": `export interface UnlockRequest {\n  recovery_key: string;\n}` },
  },
  {
    rule: "R1",
    what: "JSON.stringify({ masterKey }) (shorthand wire body)",
    files: { "src/components/y.tsx": `"use client";\nconst masterKey = "m";\nexport const send = () => JSON.stringify({ masterKey });` },
  },
  {
    rule: "R2",
    what: "a route importing the client crypto directly",
    files: { "src/app/api/bad/route.ts": `import { openText } from "@/lib/private-chat/crypto";\nexport const GET = () => openText;` },
  },
  {
    rule: "R2",
    what: "a route reaching the client crypto through a lib module (transitive)",
    files: {
      "src/lib/helper.ts": `import { enrol } from "@/lib/private-chat/crypto";\nexport const h = enrol;`,
      "src/app/api/bad/route.ts": `import { h } from "@/lib/helper";\nexport const GET = () => h;`,
    },
  },
  { rule: "R1", what: "a zod field on a MULTI-LINE chain (`z\\n  .object({ passphrase })`)", files: { "src/lib/y0.ts": `import { z } from "zod";\nexport const B = z\n  .object({\n    passphrase: z.string().optional(),\n  })\n  .strict();` } },
  { rule: "R1", what: "a zod field `newPassphrase` (substring, not exact)", files: { "src/lib/y1.ts": `import { z } from "zod";\nexport const B = z.object({ newPassphrase: z.string() });` } },
  { rule: "R1", what: "a zod field `passphraseHash`", files: { "src/lib/y2.ts": `import { z } from "zod";\nexport const B = z.object({ passphraseHash: z.string() });` } },
  { rule: "R1", what: "a zod field `masterKeyB64`", files: { "src/lib/y3.ts": `import { z } from "zod";\nexport const B = z.object({ masterKeyB64: z.string() });` } },
  { rule: "R1", what: "an *Body member `rawDek`", files: { "src/lib/y4.ts": `export type SaveBody = { rawDek: string };` } },
  { rule: "R1", what: "a zod field `recoveryKeyHint`", files: { "src/lib/y5.ts": `import { z } from "zod";\nexport const B = z.object({ recoveryKeyHint: z.string() });` } },
  {
    rule: "R2",
    what: "a server page.tsx → non-\"use client\" hook → the crypto module (transitive, via src/lib/hooks)",
    files: {
      "src/lib/hooks/use-thing.ts": `import { openText } from "@/lib/private-chat/crypto";\nexport const useThing = () => openText;`,
      "src/app/bad/page.tsx": `import { useThing } from "@/lib/hooks/use-thing";\nexport default function P() { return useThing; }`,
    },
  },
  {
    rule: "R2",
    what: "a server layout.tsx → lib module → the crypto module",
    files: {
      "src/lib/server-helper.ts": `import { enrol } from "@/lib/private-chat/crypto";\nexport const h = enrol;`,
      "src/app/bad/layout.tsx": `import { h } from "@/lib/server-helper";\nexport default function L() { return h; }`,
    },
  },
  {
    rule: "R2",
    what: "a no-\"use client\" lib module importing key-session",
    files: { "src/lib/server-ish.ts": `import { unlock } from "@/lib/private-chat/key-session";\nexport const u = unlock;` },
  },
  {
    rule: "R3",
    what: "a server file that opens an enc:v2: envelope",
    files: { "src/lib/privacy/peek.ts": `import { ENVELOPE_PREFIX } from "@/lib/private-chat/envelope";\nimport { createDecipheriv } from "node:crypto";\nexport const peek = (s: string) => s.startsWith(ENVELOPE_PREFIX) && createDecipheriv("aes-256-gcm", Buffer.alloc(32), Buffer.alloc(12));` },
  },
  {
    rule: "R3",
    what: "a decrypt beside the envelope in src/lib/private-chat/ (not a client crypto file, so NOT exempt)",
    files: { "src/lib/private-chat/server-peek.ts": `import { ENVELOPE_PREFIX } from "@/lib/private-chat/envelope";\nexport const peek = async (s: string, k: CryptoKey) => s.startsWith(ENVELOPE_PREFIX) && crypto.subtle.decrypt({ name: "AES-GCM" }, k, new Uint8Array());` },
  },
  {
    rule: "R3",
    what: "subtle.decrypt next to a literal \"enc:v2:\"",
    files: { "src/lib/privacy/peek2.ts": `export const peek = async (s: string, k: CryptoKey) => s.startsWith("enc:v2:") && crypto.subtle.decrypt({ name: "AES-GCM" }, k, new Uint8Array());` },
  },
];

function withTree(files, fn) {
  const root = mkdtempSync(path.join(os.tmpdir(), "private-crypto-guard-"));
  try {
    for (const [rel, text] of Object.entries(files)) {
      const abs = path.join(root, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, text);
    }
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function selfTest(verbose) {
  let ok = true;
  const clean = withTree(CLEAN, (r) => scanAll(r).violations);
  if (clean.length) {
    ok = false;
    console.error(`self-test FAILED: the clean fixture tree must pass but produced:\n${clean.map((x) => `  ${x.rule} ${x.at} ${x.msg}`).join("\n")}`);
  } else if (verbose) console.log("  clean fixture tree: 0 violations (as required)");
  for (const c of CASES) {
    const hits = withTree({ ...CLEAN, ...c.files }, (r) => scanAll(r).violations);
    const fired = hits.some((x) => x.rule === c.rule);
    const stray = hits.filter((x) => x.rule !== c.rule);
    if (!fired || stray.length) {
      ok = false;
      console.error(`self-test FAILED: ${c.rule} on "${c.what}" — fired=${fired}${stray.length ? `, unexpected ${stray.map((s) => s.rule + " " + s.at).join(", ")}` : ""}`);
    } else if (verbose) {
      const h = hits.find((x) => x.rule === c.rule);
      console.log(`  RED ${c.rule} fires on ${c.what}\n      ${h.at}\n      ${h.msg}`);
    }
  }
  return ok;
}

// ── main ────────────────────────────────────────────────────────────────────
const verbose = process.argv.includes("--self-test");
console.log("private-crypto-guard: self-test (each rule must go red on its fixture)");
if (!selfTest(verbose)) process.exit(1);
if (verbose) {
  console.log("self-test OK");
  process.exit(0);
}
const { n, violations } = scanAll(REPO);
if (violations.length) {
  console.error(`\n${violations.length} violation(s):`);
  for (const x of violations) console.error(`  ${x.rule}  ${x.at}\n      ${x.msg}`);
  process.exit(1);
}
console.log(`private-crypto-guard: ${n} source files scanned — R1 (secret-named wire fields), R2 (client crypto in server modules), R3 (server-side decrypt of enc:v2:) all clean`);
