"use client";

// Phase 2 admin editor for the managed catalog (item #17). Controlled-input forms
// that patch a model's fields, add/remove models, and add/replace/remove failover
// backends. Every save posts to /api/admin/char-models/edit, which re-validates
// server-side (fail-loud) and writes the Postgres doc — the "live check". `edit`
// is the parent's throwing submit: it resolves on success, rejects with the
// server's validation message on 400, which each form shows inline.

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { AdminCatalogView } from "@/lib/billing/char-catalog";
import { PROVIDERS } from "@/lib/connection/providers";

export type Model = AdminCatalogView["catalog"][number];
export type Credential = AdminCatalogView["credentials"][number];

// Providers that CAN hold an API key — the exact set validateConfig accepts for a
// credential (a non-empty ST secretKey slot). Managed "char" (secretKey "") and any
// keyless source are excluded. providers.ts is dependency-free + client-safe.
const KEY_SLOT_PROVIDERS = PROVIDERS.filter((p) => p.secretKey);
/** Throwing submit — resolves on success, rejects with the server error text. */
export type EditFn = (action: Record<string, unknown>) => Promise<void>;

const TOKENIZERS = ["", "o200k_base", "cl100k_base", "llama3", "llama", "mistral"] as const;

/** Trim → number, or null for an empty box (a "clear this field" signal). */
function numOrNull(s: string): number | null {
  return s.trim() === "" ? null : Number(s);
}

function FieldRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[10rem_1fr] items-center gap-2">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

/** Per-model field editor. Local state seeds from props on mount; the parent
 *  unmounts it on close, so re-opening always reflects the freshest saved value. */
export function ModelFieldsForm({
  model,
  backendLimit,
  edit,
  onDone,
}: {
  model: Model;
  /** Min real backend context length (§11.18), if known — used only to warn when
   *  the typed contextWindow exceeds it. Advisory; the deploy check enforces it. */
  backendLimit: number | undefined;
  edit: EditFn;
  onDone: () => void;
}) {
  const [name, setName] = useState(model.name);
  const [description, setDescription] = useState(model.description);
  const [inp, setInp] = useState(String(model.inputPerMillion));
  const [outp, setOutp] = useState(String(model.outputPerMillion));
  const [ctx, setCtx] = useState(model.contextWindow != null ? String(model.contextWindow) : "");
  const [reasoning, setReasoning] = useState(model.reasoning);
  const [mult, setMult] = useState(model.reasoningReserveMultiplier != null ? String(model.reasoningReserveMultiplier) : "");
  const [tokenizer, setTokenizer] = useState(model.tokenizer ?? "");
  const [showToUsers, setShowToUsers] = useState(model.showToUsers);
  const [temp, setTemp] = useState(model.temperature != null ? String(model.temperature) : "");
  const [topP, setTopP] = useState(model.topP != null ? String(model.topP) : "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Parsed context window for the §11.18 advisory: a finite positive number, else
  // null (empty/garbage box → no warning to show).
  const ctxParsed = Number(ctx);
  const ctxNum = ctx.trim() !== "" && Number.isFinite(ctxParsed) && ctxParsed > 0 ? ctxParsed : null;

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      await edit({
        action: "setFields",
        modelId: model.id,
        fields: {
          name,
          description,
          inputPerMillion: Number(inp),
          outputPerMillion: Number(outp),
          contextWindow: numOrNull(ctx),
          reasoning,
          reasoningReserveMultiplier: numOrNull(mult),
          tokenizer: tokenizer === "" ? null : tokenizer,
          showToUsers,
          temperature: numOrNull(temp),
          topP: numOrNull(topP),
        },
      });
      onDone();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3 space-y-2 rounded-md border bg-muted/30 p-3">
      <FieldRow label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} />
      </FieldRow>
      <FieldRow label="Description">
        <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
      </FieldRow>
      <FieldRow label="Price ($/1M tok)">
        <div className="flex items-center gap-2">
          <Input className="w-28" type="number" step="0.01" min="0" value={inp} onChange={(e) => setInp(e.target.value)} aria-label="input price" />
          <span className="text-xs text-muted-foreground">in</span>
          <Input className="w-28" type="number" step="0.01" min="0" value={outp} onChange={(e) => setOutp(e.target.value)} aria-label="output price" />
          <span className="text-xs text-muted-foreground">out</span>
        </div>
      </FieldRow>
      <FieldRow label="Context window">
        <Input className="w-40" type="number" min="1" placeholder="(sniffed)" value={ctx} onChange={(e) => setCtx(e.target.value)} />
      </FieldRow>
      {ctxNum != null && backendLimit != null && ctxNum > backendLimit && (
        <p className="text-xs text-amber-600 dark:text-amber-500">
          ⚠ {ctxNum.toLocaleString()} exceeds the smallest backend&apos;s real limit ({backendLimit.toLocaleString()}
          ). The window is trusted as-is, so a turn that fills it is rejected by the provider — and still costs a
          wallet hold. Lower it (or clear it to use the sniffed limit).{" "}
          <code className="rounded bg-muted px-1 py-0.5">npm run check:catalog</code> fails the deploy on this.
        </p>
      )}
      <FieldRow label="Tokenizer">
        <Select className="w-48" value={tokenizer} onChange={(e) => setTokenizer(e.target.value)}>
          {TOKENIZERS.map((t) => (
            <option key={t || "auto"} value={t}>
              {t === "" ? "(sniff from backend)" : t}
            </option>
          ))}
        </Select>
      </FieldRow>
      <FieldRow label="Reasoning model">
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-1.5 text-sm">
            <input type="checkbox" checked={reasoning} onChange={(e) => setReasoning(e.target.checked)} />
            reasoning
          </label>
          <Input
            className="w-28"
            type="number"
            step="0.5"
            min="1"
            max="10"
            placeholder="multiplier"
            value={mult}
            onChange={(e) => setMult(e.target.value)}
            aria-label="reasoning reserve multiplier"
          />
          <span className="text-xs text-muted-foreground">reserve ×</span>
        </div>
      </FieldRow>
      <FieldRow label="Default sampling">
        <div className="flex items-center gap-2">
          <Input className="w-24" type="number" step="0.05" min="0" max="2" placeholder="temp" value={temp} onChange={(e) => setTemp(e.target.value)} aria-label="temperature" />
          <Input className="w-24" type="number" step="0.05" min="0" max="1" placeholder="top_p" value={topP} onChange={(e) => setTopP(e.target.value)} aria-label="top_p" />
        </div>
      </FieldRow>
      <FieldRow label="Visible to users">
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" checked={showToUsers} onChange={(e) => setShowToUsers(e.target.checked)} />
          shown in the model picker
        </label>
      </FieldRow>

      {reasoning && mult.trim() === "" && (
        <p className="text-xs text-amber-600 dark:text-amber-500">
          ⚠ A reasoning model needs a reserve multiplier &gt; 1 (e.g. 3) — the boot gate refuses to start without it.
        </p>
      )}
      {err && <p className="text-sm text-red-600 dark:text-red-500">✗ {err}</p>}
      <div className="flex items-center gap-2 pt-1">
        <Button size="sm" onClick={save} disabled={busy}>
          {busy ? "Saving…" : "Save fields"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone} disabled={busy}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** Add/replace/remove failover backends for one model. */
export function BackendsEditor({ model, credentials, edit }: { model: Model; credentials: Credential[]; edit: EditFn }) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="mt-2">
      {adding ? (
        <BackendForm
          model={model}
          credentials={credentials}
          index={null}
          edit={edit}
          onDone={() => setAdding(false)}
        />
      ) : (
        <Button size="sm" variant="ghost" onClick={() => setAdding(true)} disabled={credentials.length === 0}>
          + Add backend
        </Button>
      )}
      {credentials.length === 0 && (
        <p className="mt-1 text-xs text-muted-foreground">Add a credential first (Credentials section above).</p>
      )}
    </div>
  );
}

/** One backend row form — add (index null) or edit (index ≥ 0) a backend. */
export function BackendForm({
  model,
  credentials,
  index,
  initial,
  edit,
  onDone,
}: {
  model: Model;
  credentials: Credential[];
  index: number | null;
  initial?: Model["backends"][number];
  edit: EditFn;
  onDone: () => void;
}) {
  const [credential, setCredential] = useState(initial?.credential ?? credentials[0]?.name ?? "");
  const [modelId, setModelId] = useState(initial?.model ?? "");
  const [costIn, setCostIn] = useState(initial?.cost != null ? String(initial.cost.inputPerMillion) : "");
  const [costOut, setCostOut] = useState(initial?.cost != null ? String(initial.cost.outputPerMillion) : "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      await edit({
        action: "upsertBackend",
        modelId: model.id,
        index,
        credential,
        model: modelId,
        costIn: numOrNull(costIn),
        costOut: numOrNull(costOut),
      });
      onDone();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 p-2">
      <Select className="w-40" value={credential} onChange={(e) => setCredential(e.target.value)} aria-label="credential">
        {credentials.map((c) => (
          <option key={c.name} value={c.name}>
            {c.name} ({c.provider})
          </option>
        ))}
      </Select>
      <Input className="w-56" placeholder="real upstream model id" value={modelId} onChange={(e) => setModelId(e.target.value)} aria-label="upstream model id" />
      <Input className="w-24" type="number" step="0.01" min="0" placeholder="COGS in" value={costIn} onChange={(e) => setCostIn(e.target.value)} aria-label="cogs input" />
      <Input className="w-24" type="number" step="0.01" min="0" placeholder="COGS out" value={costOut} onChange={(e) => setCostOut(e.target.value)} aria-label="cogs output" />
      <Button size="sm" onClick={save} disabled={busy || !modelId.trim()}>
        {busy ? "Saving…" : index === null ? "Add" : "Save"}
      </Button>
      <Button size="sm" variant="ghost" onClick={onDone} disabled={busy}>
        Cancel
      </Button>
      {err && <p className="w-full text-sm text-red-600 dark:text-red-500">✗ {err}</p>}
    </div>
  );
}

/** Create a new branded model (minimal skeleton — edit fields/backends after). */
export function AddModelForm({ credentials, edit }: { credentials: Credential[]; edit: EditFn }) {
  const [open, setOpen] = useState(false);
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [credential, setCredential] = useState(credentials[0]?.name ?? "");
  const [backendModel, setBackendModel] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function create() {
    setBusy(true);
    setErr(null);
    try {
      await edit({ action: "addModel", modelId: id, name, credential, backendModel });
      setId("");
      setName("");
      setBackendModel("");
      setOpen(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Create failed");
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <Button variant="outline" size="sm" onClick={() => setOpen(true)} disabled={credentials.length === 0}>
        + New model
      </Button>
    );
  }
  return (
    <div className="space-y-2 rounded-lg border bg-muted/30 p-4">
      <h3 className="text-sm font-semibold">New model</h3>
      <FieldRow label="Id (branded)">
        <Input className="w-56" placeholder="char-…" value={id} onChange={(e) => setId(e.target.value)} />
      </FieldRow>
      <FieldRow label="Name">
        <Input className="w-56" value={name} onChange={(e) => setName(e.target.value)} />
      </FieldRow>
      <FieldRow label="First backend">
        <div className="flex flex-wrap items-center gap-2">
          <Select className="w-40" value={credential} onChange={(e) => setCredential(e.target.value)} aria-label="credential">
            {credentials.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name} ({c.provider})
              </option>
            ))}
          </Select>
          <Input className="w-56" placeholder="real upstream model id" value={backendModel} onChange={(e) => setBackendModel(e.target.value)} />
        </div>
      </FieldRow>
      <p className="text-xs text-muted-foreground">Price starts at $0 — set it after creating. New models are disabled-safe until you set a price + enable.</p>
      {err && <p className="text-sm text-red-600 dark:text-red-500">✗ {err}</p>}
      <div className="flex items-center gap-2">
        <Button size="sm" onClick={create} disabled={busy || !id.trim() || !name.trim() || !backendModel.trim()}>
          {busy ? "Creating…" : "Create model"}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/**
 * Add or edit a named catalog credential (Phase 3). The API key + proxy password
 * are WRITE-ONLY: never pre-filled, and a blank box on edit keeps the current
 * secret (the server retains it). Add mode requires a key; edit mode locks the
 * name (it's the key backends reference by name — rename = delete + re-add). The
 * reverse-proxy URL is a non-secret routing URL, so it IS pre-filled on edit.
 */
export function CredentialForm({
  initial,
  edit,
  onDone,
}: {
  initial?: Credential;
  edit: EditFn;
  onDone: () => void;
}) {
  const editing = initial !== undefined;
  const [name, setName] = useState(initial?.name ?? "");
  const [provider, setProvider] = useState(initial?.provider ?? KEY_SLOT_PROVIDERS[0]?.id ?? "");
  const [apiKey, setApiKey] = useState("");
  const [reverseProxy, setReverseProxy] = useState(initial?.reverseProxy ?? "");
  const [proxyPassword, setProxyPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setErr(null);
    try {
      await edit({
        action: "upsertCredential",
        name,
        provider,
        // Write-only: send only when the operator typed something, so a blank box
        // on edit keeps the current key/password server-side.
        apiKey: apiKey.trim() || undefined,
        reverseProxy, // non-secret; "" clears it
        proxyPassword: proxyPassword.trim() || undefined,
      });
      onDone();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 space-y-2 rounded-md border bg-muted/30 p-3">
      <FieldRow label="Name">
        {editing ? (
          <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{name}</code>
        ) : (
          <Input className="w-56" placeholder="e.g. or-primary" value={name} onChange={(e) => setName(e.target.value)} />
        )}
      </FieldRow>
      <FieldRow label="Provider">
        <Select className="w-56" value={provider} onChange={(e) => setProvider(e.target.value)} aria-label="provider">
          {KEY_SLOT_PROVIDERS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label} ({p.id})
            </option>
          ))}
        </Select>
      </FieldRow>
      <FieldRow label="API key">
        <Input
          className="w-72"
          type="password"
          autoComplete="off"
          placeholder={editing ? "•••• leave blank to keep current key" : "required"}
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          aria-label="api key"
        />
      </FieldRow>
      <FieldRow label="Reverse proxy (opt)">
        <Input
          className="w-72"
          placeholder="https://my-proxy.example.com/v1"
          value={reverseProxy}
          onChange={(e) => setReverseProxy(e.target.value)}
          aria-label="reverse proxy url"
        />
      </FieldRow>
      {reverseProxy.trim() !== "" && (
        <FieldRow label="Proxy password (opt)">
          <Input
            className="w-72"
            type="password"
            autoComplete="off"
            placeholder={
              editing && initial?.hasProxyPassword ? "•••• leave blank to keep current" : "sent as the proxy bearer token"
            }
            value={proxyPassword}
            onChange={(e) => setProxyPassword(e.target.value)}
            aria-label="proxy password"
          />
        </FieldRow>
      )}
      {err && <p className="text-sm text-red-600 dark:text-red-500">✗ {err}</p>}
      <div className="flex items-center gap-2 pt-1">
        <Button
          size="sm"
          onClick={save}
          disabled={busy || !name.trim() || !provider || (!editing && !apiKey.trim())}
        >
          {busy ? "Saving…" : editing ? "Save credential" : "Add credential"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone} disabled={busy}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
