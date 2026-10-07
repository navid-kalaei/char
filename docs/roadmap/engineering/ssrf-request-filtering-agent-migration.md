# Migrate import-by-URL SSRF guard to `request-filtering-agent`

**Status:** proposed (not started) · **Surface:** every server-side fetch of a user-supplied URL — `POST /api/import/url` AND, since the 2026-10-07 audit, the BYOK base-URL fetches (see the addendum at the end)
**Prereq shipped:** CODE-FRAGILITY-AUDIT #27 (custom `safeFetch` guard) — this migration
*replaces* that custom code with a battle-tested library.

> This is a security-surface change that adds runtime dependencies and reworks tests.
> Run it through the `/feature` playbook (plan mode first). Not a mechanical edit.

---

## Context / why

Audit #27 hardened the user-supplied import-URL fetch with a hand-rolled guard in
`src/lib/ssrf.ts` (`checkPublicUrl` + `assertPublicUrl` + `safeFetch` manual-redirect
loop + `isPrivateAddr`). It works and is tested, but it re-implements what mature
libraries already do, and it left **one documented residual**: a DNS-rebinding TOCTOU
window (we resolve the hostname, then `fetch` re-resolves it — a hostile resolver can
flip the answer between the two lookups; full closure needs resolve-then-**pin**).

[`request-filtering-agent`](https://github.com/azu/request-filtering-agent) (azu, built on
`ipaddr.js`) filters DNS **at socket-connect time on every connection** and connects to the
vetted IP. That one mechanism covers, in a maintained package:

- private / reserved / link-local / cloud-metadata (`169.254.169.254`) IPs — blocked by default
- **DNS rebinding — blocked *and pinned*** (closes our residual TOCTOU)
- redirect-into-internal — each hop's connection is filtered automatically

**Intended outcome:** delete ~130 lines of custom-but-correct SSRF code, close the TOCTOU,
and inherit the library's test surface — at the cost of a second HTTP client on one path.

**Hard constraint — RETIRED 2026-10-07.** This section used to say "do NOT touch the
inference reverse-proxy path — it legitimately targets localhost/private model servers".
That was the single-user SillyTavern posture. On the hosted multi-user platform the BYOK
base URL (`reverseProxy` / `customUrl` / `azureBaseUrl`) is a user-controlled server-side
fetch target like any other, and run 1 (below) now guards it with the same `ssrf.ts`
checks. This migration therefore covers BOTH surfaces; a private model server for local
development is reached through the `CHAR_ALLOW_PRIVATE_BYOK` dev flag, not an exemption.

---

## The load-bearing constraint

`request-filtering-agent` is an `http.Agent`, and **native `fetch` (undici) cannot accept an
`http.Agent`.** The repo is `type: commonjs`, currently on native fetch, with no
agent-capable HTTP client installed. So migrating **requires** routing the import fetch
through a client that takes an agent. Chosen client: **`node-fetch` v3** — it preserves the
WHATWG `Response` shape (`.ok`, `.status`, `.headers.get`, `.arrayBuffer`, `.text`) that
`importCardFromUrl` already consumes, so downstream code is unchanged. (`got` also works but
returns its own response object → more churn.)

Both `node-fetch` v3 and `got` are **ESM-only**; the plan dynamic-`import()`s them inside the
function to avoid CJS / `scripts/ts-register.mjs` static-import friction.

---

## Steps

### 1. Dependencies
```bash
npm i request-filtering-agent node-fetch
```
`request-filtering-agent` v3 requires Node ≥20 (repo runs 24 ✅).

### 2. `src/lib/characters/import.ts` — swap the fetch block in `importCardFromUrl`
Replace the current `safeFetch(url)` call with a `node-fetch` call using the filtering agent
per hop. Keep `checkPublicUrl` only as a cheap pre-flight (http(s)-scheme gate + fast 400;
the agent does not police schemes).

```ts
import { checkPublicUrl } from "./ssrf";

const pre = checkPublicUrl(url);
if ("error" in pre) return { ok: false, status: 400, error: pre.error };

const { default: fetch } = await import("node-fetch");
const { useAgent } = await import("request-filtering-agent");

let downloadRes;
try {
  downloadRes = await fetch(url, {
    redirect: "follow",
    // Re-selects the filtering agent per hop (handles https→http redirects);
    // the agent vets the resolved IP at connect on EVERY hop → rebinding + redirect covered.
    agent: (parsedURL) => useAgent(parsedURL.href),
  });
} catch (err) {
  // request-filtering-agent throws a plain Error ("...is not allowed. Because it is
  // private IP address.") with NO `code`; Node network failures carry err.code.
  const blocked = err instanceof Error && !("code" in err) && /is not allowed/i.test(err.message);
  if (blocked) return { ok: false, status: 400, error: "That URL points at a private or local address." };
  logUpstreamError("import/url", null, err);
  return { ok: false, status: 502, error: "Couldn't reach that URL." };
}
```
Everything after `downloadRes` (content-type / disposition handling, `importCardFile`) stays as-is.

### 3. `src/lib/ssrf.ts` — trim to the pre-check
Delete `safeFetch`, `assertPublicUrl`, `isPrivateAddr`, `SsrfError`, and the `node:dns` /
`node:net` imports. Keep `checkPublicUrl` + its `isPrivateHost` helper (scheme + literal-IP
fast-fail for UX). Rewrite the header comment: enforcement now lives in the agent;
`checkPublicUrl` is a best-effort pre-filter only.

### 4. Tests
- `src/lib/ssrf.test.ts` → keep **only** the `checkPublicUrl` structural cases (scheme,
  literal private IPs). Delete the `assertPublicUrl` / `safeFetch` / `isPrivateAddr` suites
  (their behavior is now the library's, and it's transport-level — not stub-testable via our
  `node:dns` / `fetch` mocks).
- `scripts/import-native-tests.ts` → keep the `importCardFromUrl("http://127.0.0.1/…") → 400`
  integration assert (still holds, now enforced by the agent). Optionally add a
  `169.254.169.254` metadata case. The alt-encoding pure cases can stay (checkPublicUrl still
  catches them) or move — verify each still passes.

### 5. Verify (definition-of-done)
- [ ] `npm test` (ssrf.test.ts trimmed) green
- [ ] `npm run test:import-native` green — incl. the 127.0.0.1 → 400 assert
- [ ] `npm run test:route-guard`, `npx tsc --noEmit`, `npm run lint` clean
- [ ] **Runtime smoke both paths**: a real public card URL imports; a private/metadata URL
      returns 400 — confirm node-fetch v3 loads in the Next server runtime **and** under
      `ts-register` in the test (the dynamic `import()` de-risks this but needs a live run).
- [ ] Update this doc → done; update CODE-FRAGILITY-AUDIT #27 residual note (TOCTOU now closed
      by pinning); no `NEXT_PUBLIC_*` added so no Dockerfile/compose wiring, but note the new
      runtime deps in `docs/operations/deployment.md` if it enumerates deps.

---

## Honest tradeoffs (decide before committing)

1. **Second HTTP client** (`node-fetch`) + two deps for one code path — weigh against ~130
   lines of vetted custom code deleted and the TOCTOU closed.
2. **Error classification is message-matching** (`/is not allowed/`) — the library exposes no
   error code/class, so a reworded message would silently turn blocks (400) into 502s. This is
   a small *regression* vs. the current typed `SsrfError`. Consider pinning the library version
   and adding a test that asserts a blocked import still returns 400 (guards the message
   contract).
3. **Less of our own test coverage** for rebinding/redirect — inherited from the library.
4. **Bundling risk** — ESM-only deps in a CJS/Next/ts-register mix; must be smoke-tested, not
   assumed.

## Alternative (no second HTTP client)

If the deps/ESM cost isn't worth it, close the same TOCTOU with an **undici `Agent({ connect:
{ lookup } })`** passed as `dispatcher` to the existing native `fetch` — resolve+vet the host
once, then pin `fetch` to that exact IP. Keeps `safeFetch`/`checkPublicUrl` and all current
tests, adds ~20 lines, zero new runtime HTTP client. Reuse `ipaddr.js` for the private-range
check inside the custom `lookup`. This is the lighter path if the goal is only "close the
residual," not "adopt a library."

---

## References
- Library: <https://github.com/azu/request-filtering-agent> · <https://www.npmjs.com/package/request-filtering-agent>
- IP classifier it uses: <https://github.com/whitequark/ipaddr.js/>
- undici has no built-in SSRF hook: <https://github.com/nodejs/undici/issues/2019>
- OWASP SSRF Prevention (Node.js): <https://owasp.org/www-community/pages/controls/SSRF_Prevention_in_Nodejs>
- Current implementation being replaced: `src/lib/ssrf.ts`, `src/lib/characters/import.ts`; audit
  entry `docs/archive/code-quality/code-fragility-audit.md` #27.

---

## Addendum — 2026-10-07 audit: what the remaining issue IS, and why it is second

### The residual in one paragraph

`assertPublicUrl` resolves the hostname with `dns.lookup`, decides the address is public,
and returns. Native `fetch` (undici) then resolves the SAME hostname a second time to open
the socket. Nothing ties the second answer to the first. An attacker who controls the
authoritative DNS for a hostname they own can answer the first lookup with a public
address and the second with `127.0.0.1` or `169.254.169.254` — a very short TTL (or a
resolver that round-robins two records) is enough. The guard then passes, and the
connection is made to the private address it was built to block. This is the classic
DNS-rebinding time-of-check/time-of-use (TOCTOU) window.

### Where it applies today

| Surface | Guard today | TOCTOU live? |
|---|---|---|
| `POST /api/import/url` → `safeFetch` | resolve-then-reject, per hop | **yes** (the documented residual) |
| BYOK `/models` list (`nativeListModels`) | run 1: `assertByokUrl` before fetch | yes — same two-lookup shape |
| BYOK chat/structured inference (`buildModel` via the AI SDK) | run 1: `assertByokUrl` before `buildModel` | yes — the SDK opens its own sockets |
| Managed catalog credentials (`managed: true`) | none by design (operator-controlled) | n/a |

### Why it is the SECOND issue, not the first

Exploiting it needs (1) a domain whose authoritative DNS the attacker runs, (2) a resolver
path that honours a near-zero TTL or returns alternating answers, and (3) hitting the
millisecond gap between two lookups. Exploiting the BYOK hole run 1 closes needed a form
field. Real, but a project — a P1 hardening item, not an active exposure.

### What "done" means

Resolve the hostname ONCE, vet that exact address, and open the socket TO THAT ADDRESS
("resolve-then-pin"). There is no way to do this with a bare `fetch(url)`; the client
has to accept a custom connect/lookup hook. Two shapes, both already described above:

1. **`request-filtering-agent` + `node-fetch`** (the plan body) — a maintained library does
   the pinning; costs a second HTTP client and two ESM-only deps in a CJS repo.
2. **undici `Agent({ connect: { lookup } })` as `dispatcher`** (the "Alternative" section) —
   ~20 lines, zero new HTTP client, keeps every current test. **Preferred as of this
   addendum** (fewest moving parts), and it extends to the BYOK paths naturally because the
   AI SDK providers accept a custom `fetch`, so one pinned `fetch` can be handed to
   `createOpenAI` / `createAnthropic` / `createOpenRouter` for non-managed calls.

Whichever shape: the pinned connector must also run on every redirect hop (import path),
and the `managed` discriminator in `buildModel` stays the ONE switch between "pin" and
"operator-trusted".

### Small literal-range gaps (closed in run 1, listed so the migration doesn't regress them)

Not blocked by `isPrivateAddr` before 2026-10-07: IPv6 `::` (unspecified) and long-form
loopback `0:0:0:0:0:0:0:1`, 6to4 (`2002::/16`), Teredo (`2001:0::/32`), NAT64
(`64:ff9b::/96`), IPv6 multicast (`ff00::/8`), and IPv4 `192.0.0.0/24`, `198.18.0.0/15`,
`224.0.0.0/4`, `240.0.0.0/4`. `ssrf.test.ts` pins each. `ipaddr.js`'s `range()` covers the
same set if the library path is taken — verify with those tests, don't assume.

### Order of work

Run 1 (BYOK guard + ranges + dev flag) ships first and is a prerequisite: it decides the
`managed`/BYOK seam the pinned connector plugs into. Then this migration, planned once,
covering import-by-URL and BYOK together.
