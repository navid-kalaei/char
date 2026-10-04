// Typed client-side fetch wrapper. Every component fetch in the app hand-rolls
// the same five steps — set Content-Type, JSON.parse, the `.catch(() => ({}))`
// defensive parse, an `{ error }` fallback, and an unchecked `as Type` cast. This
// centralizes them so callers stop re-implementing (and mis-implementing) them.
//
// Auth is implicit same-origin cookies: the session cookie rides along with every
// request automatically, so there is no Authorization header to set. If we ever
// move off cookie auth, the header injection point is `request()` below.

import { z, type ZodType } from "zod";
import { ENROLL_2FA_PATH, TWO_FACTOR_REQUIRED_CODE } from "@/lib/auth/auth-paths";

/**
 * The error body every API route returns on a non-2xx (`{ error, code }` — see
 * report-error/upstream-error). Exported because the streaming chat pump reads
 * the same shape off a raw fetch: one schema, so the wire contract can't drift
 * between the two readers.
 */
export const ApiErrorBodySchema = z.object({
  error: z.string().optional(),
  code: z.string().optional(),
});
export type ApiErrorBody = z.infer<typeof ApiErrorBodySchema>;

/** Parse an error body tolerantly — a non-conforming body yields `{}`, never throws. */
export function parseApiErrorBody(body: unknown): ApiErrorBody {
  return ApiErrorBodySchema.safeParse(body).data ?? {};
}

/**
 * A failed HTTP response, normalized to a status + a human-usable message.
 * @public — thrown by every api-client call; callers narrow on `instanceof`
 * (e.g. a 402 paywall) and `useAsyncAction` surfaces `.message`.
 */
export class ApiError extends Error {
  readonly status: number;
  /** The server's machine-readable `{ code }`, when it sent one — lets callers
   *  branch on the case (e.g. `avatar_not_generated`) instead of matching
   *  human-facing message text. */
  readonly code?: string;
  /**
   * The raw parsed error body. A few refusals are RESOLVABLE and ship the
   * material to resolve them with (the H2 distinctness gate sends the original
   * to compare against), which `{ error, code }` alone can't
   * carry. `unknown` on purpose: the caller safeParses the shape it expects
   * (rule 4) — this is a wire boundary, not a typed payload.
   */
  readonly body: unknown;
  constructor(status: number, message: string, code?: string, body?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

/**
 * What a request that never got a response says. The browser's own rejection
 * is a TypeError whose text is plumbing and differs by engine ("Failed to
 * fetch", "Load failed", "NetworkError when attempting to fetch resource"), and
 * ~46 catch sites show `err.message` — a failed comment post read "Failed to
 * fetch" (VT-135). Same sentence the connection screens already used.
 */
export const NETWORK_ERROR_MESSAGE = "Couldn't reach the server — check your internet connection and try again.";

/**
 * The request never got a response (offline, DNS, a dropped connection). Not an
 * `ApiError` — there is no status — but its `.message` is a sentence a user can
 * act on, so every `err instanceof Error ? err.message : …` site reads right.
 * @public — callers may narrow on it.
 */
export class NetworkError extends Error {
  constructor(cause: unknown) {
    super(NETWORK_ERROR_MESSAGE, { cause });
    this.name = "NetworkError";
  }
}

/** `fetch`, with a network failure turned into a `NetworkError`. An abort is
 *  NOT one (it rejects with a DOMException, not a TypeError) and passes through
 *  untouched, so callers' `signal.aborted` / `AbortError` checks still hold. */
async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    if (err instanceof TypeError) throw new NetworkError(err);
    throw err;
  }
}

/** Parse a JSON body tolerantly — an empty/non-JSON body becomes `{}` rather than throwing. */
async function parseJson(res: Response): Promise<unknown> {
  return res.json().catch(() => ({}));
}

/** Pull a server-provided `{ error }` message off a body, else fall back. */
function messageFromBody(body: unknown, fallback: string): string {
  return parseApiErrorBody(body).error || fallback;
}

export interface ApiOptions {
  signal?: AbortSignal;
  headers?: Record<string, string>;
  cache?: RequestCache;
}

interface RequestInternals<T> extends ApiOptions {
  body?: unknown;
  schema?: ZodType<T>;
}

async function request<T>(
  method: string,
  url: string,
  { body, schema, signal, headers, cache }: RequestInternals<T> = {},
): Promise<T> {
  const h: Record<string, string> = { ...headers };
  let payload: BodyInit | undefined;
  if (body instanceof FormData) {
    // Let the browser set multipart/form-data + the boundary; never JSON-encode.
    payload = body;
  } else if (body !== undefined) {
    h["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await send(url, { method, headers: h, body: payload, signal, cache });
  const json = await parseJson(res);
  if (!res.ok) {
    const errBody = parseApiErrorBody(json);
    const message = errBody.error || res.statusText || "Request failed";
    // An un-enrolled admin hitting a `withAdmin` route gets 403 TwoFactorRequired.
    // Enrolling is the ONLY resolution, so steer them there globally instead of
    // failing silently — this covers every admin action (publish, tag metadata,
    // char-models, …) from one place. A throw still follows so the caller's
    // busy/loading state clears even as the navigation begins.
    if (
      res.status === 403 &&
      message === TWO_FACTOR_REQUIRED_CODE &&
      typeof window !== "undefined" &&
      !window.location.pathname.startsWith("/settings/account")
    ) {
      window.location.assign(ENROLL_2FA_PATH);
    }
    throw new ApiError(res.status, message, errBody.code, json);
  }
  // When a schema is supplied, the boundary cast dies here: parse throws on a
  // shape mismatch instead of silently trusting the server.
  return schema ? schema.parse(json) : (json as T);
}

/** GET + parse JSON. Pass a zod schema to validate the body at the boundary. */
export function apiGet<T>(url: string, schema?: ZodType<T>, opts?: ApiOptions): Promise<T> {
  return request<T>("GET", url, { schema, ...opts });
}

/** Send a JSON body via any method (POST/PUT/PATCH/DELETE) + parse the JSON response. */
export function apiSend<T>(
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
  schema?: ZodType<T>,
  opts?: ApiOptions,
): Promise<T> {
  return request<T>(method, url, { body, schema, ...opts });
}

/**
 * GET a binary body (downloads). Returns the blob + the filename parsed from
 * Content-Disposition (caller drives the `<a download>` click). Throws ApiError
 * on a non-2xx, reading the JSON `{ error }` the server sends on failure.
 */
export async function apiBlob(
  url: string,
  opts?: ApiOptions,
): Promise<{ blob: Blob; filename: string | null }> {
  const res = await send(url, {
    method: "GET",
    headers: { Accept: "application/json", ...opts?.headers },
    signal: opts?.signal,
    cache: opts?.cache,
  });
  if (!res.ok) {
    throw new ApiError(res.status, messageFromBody(await parseJson(res), res.statusText || "Download failed"));
  }
  const filename = res.headers.get("Content-Disposition")?.match(/filename="?([^"]+)"?/)?.[1] ?? null;
  return { blob: await res.blob(), filename };
}
