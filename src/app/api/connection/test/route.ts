import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { stForCurrentUser } from "@/lib/auth/st-provision";
import { getProvider } from "@/lib/providers";
import { writeSecret, readSecretValue } from "@/lib/secrets";
import { nativeInference } from "@/lib/decouple-flags";
import { nativeListModels, nonStreamNativeGenerate } from "@/lib/inference";
import { DEFAULT_CONNECTION, readSettings, type ConnectionSettings } from "@/lib/settings";
import { buildGenerateBody, buildStatusBody, parseModels } from "@/lib/connection";
import {
  classifyUpstreamError,
  logUpstreamError,
  messageForCode,
  redactSecrets,
  safeProviderDetail,
} from "@/lib/upstream-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface TestBody extends Partial<ConnectionSettings> {
  /** When present, the key is written to ST before testing. */
  apiKey?: string;
  label?: string;
}

export async function POST(req: Request) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let body: TestBody;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const conn: ConnectionSettings = { ...DEFAULT_CONNECTION, ...body };
  const provider = getProvider(conn.source);
  if (!provider) {
    return NextResponse.json({ ok: false, error: "Unknown provider" }, { status: 400 });
  }
  // Lazily resolve the ST client — only the ST (flag-off) branches need it, so
  // native mode never opens an ST session just to test a key.
  const getSt = () => stForCurrentUser(userId);

  // The browser never receives the stored proxy password (it's write-only), so
  // a blank value here means "use the saved one" — pull it from disk so testing
  // a saved proxy connection still works without re-entering the secret.
  if (!conn.proxyPassword) {
    const saved = await readSettings(userId);
    conn.proxyPassword = saved.connection.proxyPassword;
  }

  // 1) Persist a freshly-entered key (via the secret seam) so status/probe can
  //    read it. While inference still routes through ST the seam dual-writes to
  //    ST, so the validation calls below resolve the key.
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

  // Native validation key: the key was just saved through the secret seam, so
  // read it back raw (covers both a freshly-entered key and a saved one).
  const nativeKey =
    nativeInference() && provider.secretKey ? await readSecretValue(userId, provider.secretKey) : null;

  // 2) For sources ST can enumerate, ask for the live model list — this both
  //    validates the key and powers the model dropdown.
  if (provider.listsModels) {
    try {
      if (nativeInference()) {
        // Phase 2b: enumerate the provider's own /models directly.
        const listed = await nativeListModels(conn, nativeKey);
        if (!listed.ok && listed.models.length === 0) {
          logUpstreamError("connection/status", listed.status, (listed.detail ?? "").slice(0, 500));
          const friendly = classifyUpstreamError(listed.status || null, listed.detail ?? "");
          return NextResponse.json({
            ok: false,
            error:
              friendly.message ||
              "Connection failed — check the API key and any endpoint/proxy URL.",
          });
        }
        return NextResponse.json({ ok: true, models: listed.models, listed: true });
      }
      const res = await (await getSt()).fetch("/api/backends/chat-completions/status", {
        method: "POST",
        body: buildStatusBody(conn),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const errored =
        !res.ok || (data?.error === true && data?.bypass !== true);
      const models = parseModels(data);
      if (errored && models.length === 0) {
        logUpstreamError("connection/status", res.status, JSON.stringify(data).slice(0, 500));
        // The provider's own message is the actionable clue on this page —
        // keep it, but redacted and truncated, never a raw passthrough.
        const providerMsg =
          typeof data?.message === "string" ? redactSecrets(data.message).slice(0, 240) : "";
        return NextResponse.json({
          ok: false,
          error:
            providerMsg ||
            "Connection failed — check the API key and any endpoint/proxy URL.",
        });
      }
      return NextResponse.json({ ok: true, models, listed: true });
    } catch (err) {
      logUpstreamError("connection/status", null, err);
      return NextResponse.json(
        { ok: false, error: messageForCode("backend_unreachable") },
        { status: 502 }
      );
    }
  }

  // 3) Sources without a /status enumerator (Claude, Perplexity, AI21…) — do a
  //    tiny generate to prove the credentials work.
  try {
    const probeBody = buildGenerateBody(conn, {
      messages: [{ role: "user", content: "Hi" }],
      stream: false,
      maxTokens: 1,
      temperature: 0,
    });
    const res = nativeInference()
      ? await nonStreamNativeGenerate(conn, probeBody, nativeKey)
      : await (await getSt()).fetch("/api/backends/chat-completions/generate", {
          method: "POST",
          body: probeBody,
        });
    if (!res.ok) {
      const raw = await res.text().catch(() => "");
      logUpstreamError("connection/probe", res.status, raw);
      // Classified summary up top; the provider's own (sanitized) message as
      // the detail line — that's the part that says "key expired" in plain words.
      const friendly = classifyUpstreamError(res.status, raw);
      return NextResponse.json({
        ok: false,
        error: friendly.message,
        detail: safeProviderDetail(raw),
      });
    }
    const data = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    if (data?.error) {
      logUpstreamError("connection/probe", res.status, JSON.stringify(data).slice(0, 500));
      const friendly = classifyUpstreamError(null, data.error.message ?? "");
      return NextResponse.json({
        ok: false,
        error: friendly.message,
        detail: data.error.message ? redactSecrets(data.error.message).slice(0, 240) : undefined,
      });
    }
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
}
