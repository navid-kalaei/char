import { randomUUID } from "crypto";
import { z } from "zod";
import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { ConnectionSchema } from "@/lib/settings/settings-schema";
import { getProvider } from "@/lib/connection/providers";
import { writeSecret, readSecretValue } from "@/lib/connection/secrets";
import { nativeListModels, nonStreamNativeGenerate } from "@/lib/inference";
import { DEFAULT_CONNECTION, readSettings, type ConnectionSettings } from "@/lib/settings/settings";
import { buildGenerateBody } from "@/lib/connection/connection";
import { rejectedByokUrl } from "@/lib/connection/byok-urls";
import { recordUsage } from "@/lib/billing/usage-log";
import {
  classifyUpstreamError,
  handleUpstreamError,
  logUpstreamError,
  messageForCode,
  redactSecrets,
  safeProviderDetail,
} from "@/lib/inference/upstream-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Partial connection (only the fields the client sends) + an optional key/label.
/** Ceiling on the credential-probe generate (#22). A user is waiting on this button
 *  and the route declares no maxDuration, so an unsignalled call hangs the request
 *  indefinitely. 15s is generous for a 1-token probe. */
const CONNECTION_PROBE_TIMEOUT_MS = 15_000;

const TestBodySchema = ConnectionSchema.partial().extend({
  /** When present, the key is written before testing. */
  apiKey: z.string().optional(),
  label: z.string().optional(),
});

export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, TestBodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;

  const conn: ConnectionSettings = { ...DEFAULT_CONNECTION, ...body };
  const provider = getProvider(conn.source);
  if (!provider) {
    return NextResponse.json({ ok: false, error: "Unknown provider" }, { status: 400 });
  }
  // This route fetches whatever base URL the body names, before anything is
  // saved — so it is the most direct SSRF door and gets the check first.
  const badUrl = await rejectedByokUrl(conn);
  if (badUrl) return NextResponse.json({ ok: false, error: badUrl.error }, { status: 400 });
  // The browser never receives the stored proxy password (it's write-only), so
  // a blank value here means "use the saved one" — pull it from disk so testing
  // a saved proxy connection still works without re-entering the secret.
  if (!conn.proxyPassword) {
    const saved = await readSettings(userId);
    conn.proxyPassword = saved.connection.proxyPassword;
  }

  // 1) Persist a freshly-entered key (via the secret seam) so the validation
  //    calls below can read it back.
  if (body.apiKey && body.apiKey.trim() && provider.secretKey) {
    try {
      await writeSecret(
        userId,
        provider.secretKey,
        body.apiKey.trim(),
        body.label?.trim() || `${provider.label} (Char)`
      );
    } catch (err) {
      logUpstreamError("connection/secrets-write", null, err);
      return NextResponse.json(
        { ok: false, error: "Could not save the key. Try again in a moment." },
        { status: 502 }
      );
    }
  }

  // Validation key: the key was just saved through the secret seam, so read it
  // back raw (covers both a freshly-entered key and a saved one).
  const nativeKey = provider.secretKey ? await readSecretValue(userId, provider.secretKey) : null;

  // 2) For sources that enumerate, list the provider's own /models — this both
  //    validates the key and powers the model dropdown.
  if (provider.listsModels) {
    try {
      const listed = await nativeListModels(conn, nativeKey);
      if (!listed.ok && listed.models.length === 0) {
        const friendly = handleUpstreamError("connection/status", listed.status || null, listed.detail ?? "");
        return NextResponse.json({
          ok: false,
          error:
            friendly.message ||
            "Connection failed — check the API key and any endpoint/proxy URL.",
        });
      }
      return NextResponse.json({ ok: true, models: listed.models, listed: true });
    } catch (err) {
      logUpstreamError("connection/status", null, err);
      return NextResponse.json(
        { ok: false, error: messageForCode("backend_unreachable") },
        { status: 502 }
      );
    }
  }

  // 3) Sources without a /models enumerator (Claude, Perplexity, AI21…) — do a
  //    tiny generate to prove the credentials work.
  try {
    const probeBody = buildGenerateBody(conn, {
      messages: [{ role: "user", content: "Hi" }],
      stream: false,
      maxTokens: 1,
      temperature: 0,
    });
    const res = await nonStreamNativeGenerate(
      conn,
      probeBody,
      nativeKey,
      AbortSignal.timeout(CONNECTION_PROBE_TIMEOUT_MS)
    );
    if (!res.ok) {
      const raw = await res.text().catch(() => "");
      // Classified summary up top; the provider's own (sanitized) message as
      // the detail line — that's the part that says "key expired" in plain words.
      const friendly = handleUpstreamError("connection/probe", res.status, raw);
      return NextResponse.json({
        ok: false,
        error: friendly.message,
        detail: safeProviderDetail(raw),
      });
    }
    const data = (await res.json().catch(() => ({}))) as {
      error?: { message?: string };
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    if (data?.error) {
      logUpstreamError("connection/probe", res.status, JSON.stringify(data).slice(0, 500));
      const friendly = classifyUpstreamError(null, data.error.message ?? "");
      return NextResponse.json({
        ok: false,
        error: friendly.message,
        detail: data.error.message ? redactSecrets(data.error.message).slice(0, 240) : undefined,
      });
    }
    // The probe was a REAL 1-token generation on the user's own key — record it
    // (spend-tracking invariant). BYOK semantics: their spend, costUsd 0/unknown.
    void recordUsage({
      userId,
      // A real 1-token generation on the user's own key — their spend.
      metered: true,
      kind: "task",
      task: "connection_probe",
      provider: conn.source,
      model: conn.model,
      servedModel: conn.model,
      servedCredential: null,
      promptTokens: typeof data.usage?.prompt_tokens === "number" ? data.usage.prompt_tokens : 1,
      completionTokens: typeof data.usage?.completion_tokens === "number" ? data.usage.completion_tokens : 1,
      tokenSource: typeof data.usage?.prompt_tokens === "number" ? "provider" : "estimated",
      costUsd: 0,
      priceKnown: false,
      dedupKey: `probe:${randomUUID()}`,
    });
    return NextResponse.json({
      ok: true,
      models: (provider.suggestedModels ?? []).map((id) => ({ id })),
      listed: false,
    });
  } catch (err) {
    logUpstreamError("connection/probe", null, err);
    return NextResponse.json(
      { ok: false, error: messageForCode("backend_unreachable") },
      { status: 502 }
    );
  }
});
