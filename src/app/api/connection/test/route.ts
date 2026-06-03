import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { stForCurrentUser } from "@/lib/auth/st-provision";
import { getProvider } from "@/lib/providers";
import { DEFAULT_CONNECTION, readSettings, type ConnectionSettings } from "@/lib/settings";
import { buildGenerateBody, buildStatusBody } from "@/lib/connection";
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

interface ModelInfo {
  id: string;
  name?: string;
}

function parseModels(data: unknown): ModelInfo[] {
  if (!data || typeof data !== "object") return [];
  const obj = data as Record<string, unknown>;
  // Most sources: { data: [...] }. Some (pollinations) return a bare array.
  const list = Array.isArray(obj.data)
    ? obj.data
    : Array.isArray(data)
      ? (data as unknown[])
      : Array.isArray((obj.data as Record<string, unknown>)?.data)
        ? ((obj.data as Record<string, unknown>).data as unknown[])
        : [];
  const seen = new Set<string>();
  const out: ModelInfo[] = [];
  for (const m of list) {
    if (m && typeof m === "object" && typeof (m as ModelInfo).id === "string") {
      const id = (m as ModelInfo).id;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ id, name: (m as { name?: string }).name });
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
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
  const st = await stForCurrentUser(userId);

  // The browser never receives the stored proxy password (it's write-only), so
  // a blank value here means "use the saved one" — pull it from disk so testing
  // a saved proxy connection still works without re-entering the secret.
  if (!conn.proxyPassword) {
    const saved = await readSettings(userId);
    conn.proxyPassword = saved.connection.proxyPassword;
  }

  // 1) Persist a freshly-entered key so status/probe can read it.
  if (body.apiKey && body.apiKey.trim() && provider.secretKey) {
    try {
      const w = await st.fetch("/api/secrets/write", {
        method: "POST",
        body: {
          key: provider.secretKey,
          value: body.apiKey.trim(),
          label: body.label?.trim() || `${provider.label} (Loob)`,
        },
      });
      if (!w.ok) {
        logUpstreamError("connection/secrets-write", w.status, await w.text().catch(() => ""));
        return NextResponse.json(
          { ok: false, error: "Could not save the key. Try again in a moment." },
          { status: 502 }
        );
      }
    } catch (err) {
      logUpstreamError("connection/secrets-write", null, err);
      return NextResponse.json(
        { ok: false, error: messageForCode("backend_unreachable") },
        { status: 502 }
      );
    }
  }

  // 2) For sources ST can enumerate, ask for the live model list — this both
  //    validates the key and powers the model dropdown.
  if (provider.listsModels) {
    try {
      const res = await st.fetch("/api/backends/chat-completions/status", {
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
    const res = await st.fetch("/api/backends/chat-completions/generate", {
      method: "POST",
      body: buildGenerateBody(conn, {
        messages: [{ role: "user", content: "Hi" }],
        stream: false,
        maxTokens: 1,
        temperature: 0,
      }),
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
