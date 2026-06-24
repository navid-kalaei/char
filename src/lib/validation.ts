// Shared zod validation helpers — the one place "parse this JSON" is expressed.
//
// Policy (see docs/ZOD-VALIDATION-PLAN.md):
//  - WRITES validate then throw (parseOrThrow): a malformed document can never be
//    persisted, so every stored row is valid by construction.
//  - READS validate then fall back (parseOrDefault): a malformed/legacy row logs
//    and degrades to a safe default instead of crashing a page.
//  - TELEMETRY writes are lenient (parseLenient): a bad event is logged + stored
//    as-is rather than throwing inside a hot path.

import type { z } from "zod";

// A schema whose OUTPUT is T, with the input left open. This matters because a
// schema built from `.default(...)` fields has an input type (all-optional) that
// differs from its output type T — `z.ZodType<T>` (input=output=T) would reject
// it. Typing by output only lets defaulted schemas satisfy the param.
export type Schema<T> = z.ZodType<T, z.ZodTypeDef, unknown>;

export class ValidationError extends Error {
  ctx: string;
  issues: z.ZodIssue[];
  constructor(ctx: string, issues: z.ZodIssue[]) {
    super(`validation failed for ${ctx}: ${issues.map((i) => i.message).join("; ")}`);
    this.name = "ValidationError";
    this.ctx = ctx;
    this.issues = issues;
  }
}

/** Validate a value that MUST be well-formed; throws ValidationError on failure. */
export function parseOrThrow<T>(schema: Schema<T>, value: unknown, ctx: string): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  console.error(`[validation] ${ctx} rejected on write`, result.error.issues);
  throw new ValidationError(ctx, result.error.issues);
}

/** Validate a stored value; on failure log + return `fallback` (fail-safe read). */
export function parseOrDefault<T>(schema: Schema<T>, value: unknown, fallback: T, ctx: string): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  console.warn(`[validation] ${ctx} failed on read, using default`, result.error.issues);
  return fallback;
}

/** Validate leniently: return parsed data on success, else log + return the raw
 *  value unchanged. For telemetry, where dropping/throwing is worse than a
 *  slightly-off record. */
export function parseLenient<T>(schema: Schema<T>, value: T, ctx: string): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  console.warn(`[validation] ${ctx} failed (stored as-is)`, result.error.issues);
  return value;
}

export type BodyResult<T> = { ok: true; data: T } | { ok: false; status: number; error: string };

/**
 * Parse + validate a request JSON body against a schema at the API edge.
 * Returns a discriminated result so the route can early-return a clean 400:
 *
 *   const parsed = await readJsonBody(req, Schema);
 *   if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
 *   const body = parsed.data;
 *
 * Never throws on bad input — malformed JSON and schema failures both become a 400.
 */
export async function readJsonBody<T>(req: Request, schema: Schema<T>): Promise<BodyResult<T>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON body" };
  }
  const result = schema.safeParse(raw);
  if (result.success) return { ok: true, data: result.data };
  const error =
    result.error.issues
      .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
      .join("; ") || "Invalid request body";
  return { ok: false, status: 400, error };
}
