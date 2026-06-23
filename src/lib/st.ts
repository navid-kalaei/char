const ST_BASE_URL = process.env.ST_BASE_URL ?? "http://127.0.0.1:9779";

interface Session {
  cookie: string;
  csrfToken: string;
  fetchedAt: number;
}

const SESSION_TTL_MS = 30 * 60 * 1000;

// Sessions are keyed so each ST user (and the anonymous/default client) gets its
// own cookie + CSRF token. ST binds CSRF per session, so a token minted for one
// user is rejected for another — there is no shared global token once accounts
// are on. The "__anon__" key is the legacy single-user path (no login); it stays
// correct as long as ST runs with enableUserAccounts:false, and is replaced by
// per-user sessions once multi-user is enabled.
const ANON_KEY = "__anon__";
const sessions = new Map<string, Session>();
const inflight = new Map<string, Promise<Session>>();

function joinCookies(setCookies: string[]): string {
  return setCookies
    .map((c) => c.split(";")[0])
    .filter(Boolean)
    .join("; ");
}

function readSetCookies(res: Response): string[] {
  return typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : parseSetCookieFallback(res.headers.get("set-cookie") ?? "");
}

/** GET /csrf-token under an (optional) cookie, returning the fresh cookie+token. */
async function fetchCsrf(cookie?: string): Promise<{ cookie: string; csrfToken: string }> {
  const res = await fetch(`${ST_BASE_URL}/csrf-token`, {
    method: "GET",
    headers: { Accept: "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`ST /csrf-token failed: ${res.status} ${res.statusText}`);
  }
  const fresh = joinCookies(readSetCookies(res));
  const body = (await res.json()) as { token: string };
  // If ST didn't rotate the cookie (already authenticated session), keep ours.
  return { cookie: fresh || cookie || "", csrfToken: body.token };
}

/** Anonymous/default session: just a CSRF token. Legacy single-user path. */
async function refreshAnon(): Promise<Session> {
  const { cookie, csrfToken } = await fetchCsrf();
  if (!cookie) throw new Error("ST did not return a session cookie");
  if (process.env.ST_DEBUG) console.log("[st] anon session refreshed", { cookie });
  return { cookie, csrfToken, fetchedAt: Date.now() };
}

/**
 * Authenticated per-user session: bootstrap an anon cookie+CSRF, POST the
 * credentials to /api/users/login, then re-fetch the CSRF token bound to the
 * now-authenticated cookie. ST's login requires the CSRF header even on the
 * login call itself, hence the bootstrap step.
 */
async function login(handle: string, password: string): Promise<Session> {
  const boot = await fetchCsrf();
  const res = await fetch(`${ST_BASE_URL}/api/users/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Cookie: boot.cookie,
      "x-csrf-token": boot.csrfToken,
    },
    body: JSON.stringify({ handle, password }),
    cache: "no-store",
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`ST login failed for ${handle}: ${res.status} ${text.slice(0, 200)}`);
  }
  const authedCookie = joinCookies(readSetCookies(res)) || boot.cookie;
  // The authenticated session has its own CSRF token — fetch it under the new
  // cookie so subsequent state-changing requests are accepted.
  const { cookie, csrfToken } = await fetchCsrf(authedCookie);
  if (process.env.ST_DEBUG) console.log("[st] user session", { handle });
  return { cookie: cookie || authedCookie, csrfToken, fetchedAt: Date.now() };
}

async function getKeyedSession(
  key: string,
  refresher: () => Promise<Session>
): Promise<Session> {
  const cached = sessions.get(key);
  if (cached && Date.now() - cached.fetchedAt < SESSION_TTL_MS) return cached;
  const pending = inflight.get(key);
  if (pending) return pending;
  const run = refresher()
    .then((s) => {
      sessions.set(key, s);
      return s;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, run);
  return run;
}

function invalidate(key: string) {
  sessions.delete(key);
}

interface StRequestInit extends Omit<RequestInit, "headers" | "body"> {
  body?: unknown;
  headers?: Record<string, string>;
}

async function keyedFetch(
  key: string,
  refresher: () => Promise<Session>,
  path: string,
  init: StRequestInit = {}
): Promise<Response> {
  const send = async (session: Session): Promise<Response> => {
    const headers: Record<string, string> = {
      Cookie: session.cookie,
      "x-csrf-token": session.csrfToken,
      ...(init.headers ?? {}),
    };
    let body: BodyInit | undefined;
    if (init.body !== undefined) {
      const b = init.body;
      if (
        typeof b === "string" ||
        b instanceof ArrayBuffer ||
        b instanceof Uint8Array ||
        b instanceof FormData ||
        b instanceof Blob ||
        b instanceof ReadableStream
      ) {
        // Let fetch infer Content-Type (multipart boundary, etc.).
        body = b as BodyInit;
      } else {
        headers["Content-Type"] = headers["Content-Type"] ?? "application/json";
        body = JSON.stringify(b);
      }
    }
    // Never let Next.js cache ST responses — character/chat data is live and
    // mutates out from under us (create, edit, archive, delete). A cached
    // /api/characters/all would keep showing a character after it's deleted.
    return fetch(`${ST_BASE_URL}${path}`, { ...init, headers, body, cache: "no-store" });
  };

  let session = await getKeyedSession(key, refresher);
  let res = await send(session);
  if (res.status === 403) {
    // CSRF/session expired — refresh once and retry.
    invalidate(key);
    session = await getKeyedSession(key, refresher);
    res = await send(session);
  }
  return res;
}

/** A bound ST client: every call rides the same keyed session. */
export interface StClient {
  baseUrl: string;
  fetch(path: string, init?: StRequestInit): Promise<Response>;
  postJson<T>(path: string, body?: unknown): Promise<T>;
  getRaw(path: string): Promise<Response>;
}

function makeClient(key: string, refresher: () => Promise<Session>): StClient {
  const fetchFn = (path: string, init: StRequestInit = {}) =>
    keyedFetch(key, refresher, path, init);
  return {
    baseUrl: ST_BASE_URL,
    fetch: fetchFn,
    async postJson<T>(path: string, body: unknown = {}): Promise<T> {
      const res = await fetchFn(path, { method: "POST", body });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`ST POST ${path} failed: ${res.status} ${text.slice(0, 200)}`);
      }
      return (await res.json()) as T;
    },
    getRaw(path: string): Promise<Response> {
      return fetchFn(path, { method: "GET" });
    },
  };
}

function parseSetCookieFallback(header: string): string[] {
  if (!header) return [];
  return header.split(/,(?=\s*[A-Za-z0-9!#$%&'*+\-.^_`|~]+=)/g);
}

/**
 * Legacy anonymous/default-user client. Correct only while ST runs with
 * enableUserAccounts:false. Per-user callers should use stForUser / the
 * current-user accessor instead; this is removed once all callers migrate.
 */
export const st: StClient = makeClient(ANON_KEY, refreshAnon);

/** A client authenticated as a specific ST account (real login per user). */
export function stForUser(handle: string, password: string): StClient {
  return makeClient(`user:${handle}`, () => login(handle, password));
}

/**
 * The ST admin client char uses to create/disable user accounts. Requires
 * ST_ADMIN_HANDLE/ST_ADMIN_PASSWORD and ST started with enableUserAccounts:true.
 */
export function stAdmin(): StClient {
  const handle = process.env.ST_ADMIN_HANDLE;
  const password = process.env.ST_ADMIN_PASSWORD;
  if (!handle || !password) {
    throw new Error("ST_ADMIN_HANDLE / ST_ADMIN_PASSWORD are not set");
  }
  return stForUser(handle, password);
}
