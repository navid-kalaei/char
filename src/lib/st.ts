const ST_BASE_URL = process.env.ST_BASE_URL ?? "http://127.0.0.1:9779";

interface Session {
  cookie: string;
  csrfToken: string;
  fetchedAt: number;
}

const SESSION_TTL_MS = 30 * 60 * 1000;
let cached: Session | null = null;
let inflight: Promise<Session> | null = null;

async function refreshSession(): Promise<Session> {
  const res = await fetch(`${ST_BASE_URL}/csrf-token`, {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`ST /csrf-token failed: ${res.status} ${res.statusText}`);
  }
  // ST sets two cookies (session payload + signature); send them all back.
  const setCookies =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : parseSetCookieFallback(res.headers.get("set-cookie") ?? "");
  const cookie = setCookies
    .map((c) => c.split(";")[0])
    .filter(Boolean)
    .join("; ");
  if (!cookie) {
    throw new Error(
      `ST did not return a session cookie (raw=${JSON.stringify(res.headers.get("set-cookie"))})`
    );
  }
  const body = (await res.json()) as { token: string };
  if (process.env.ST_DEBUG) {
    console.log("[st] session refreshed", { cookie, token: body.token });
  }
  return { cookie, csrfToken: body.token, fetchedAt: Date.now() };
}

function parseSetCookieFallback(header: string): string[] {
  if (!header) return [];
  return header.split(/,(?=\s*[A-Za-z0-9!#$%&'*+\-.^_`|~]+=)/g);
}

async function getSession(): Promise<Session> {
  if (cached && Date.now() - cached.fetchedAt < SESSION_TTL_MS) return cached;
  if (inflight) return inflight;
  inflight = refreshSession()
    .then((s) => {
      cached = s;
      return s;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

function invalidateSession() {
  cached = null;
}

interface StRequestInit extends Omit<RequestInit, "headers" | "body"> {
  body?: unknown;
  headers?: Record<string, string>;
}

async function stFetch(path: string, init: StRequestInit = {}): Promise<Response> {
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

  let session = await getSession();
  let res = await send(session);
  if (res.status === 403) {
    // CSRF/session expired — refresh once and retry.
    invalidateSession();
    session = await getSession();
    res = await send(session);
  }
  return res;
}

export const st = {
  baseUrl: ST_BASE_URL,
  fetch: stFetch,
  async postJson<T>(path: string, body: unknown = {}): Promise<T> {
    const res = await stFetch(path, { method: "POST", body });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`ST POST ${path} failed: ${res.status} ${text.slice(0, 200)}`);
    }
    return (await res.json()) as T;
  },
  async getRaw(path: string): Promise<Response> {
    return stFetch(path, { method: "GET" });
  },
};
