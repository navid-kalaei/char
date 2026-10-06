"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import Link from "next/link";
import { ApiError, apiSend } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { CharCount } from "@/components/char-count";
import {
  PERSONA_POSITION,
  PERSONA_ROLE,
  type Persona,
  type PersonaPosition,
  type PersonaRole,
} from "@/lib/personas/persona-types";
import { PublishPersonaSection, type PublishedState } from "./publish-persona";
import { PERSONAS_API, PERSONA_ACTIVE_API, personaApi, personaAvatarApi } from "@/lib/api-urls";
import { PersonaResponseSchema } from "@/lib/validators";

interface PersonaFormProps {
  persona?: Persona;
  isDefault?: boolean;
  /** Community publish state (edit page only) — null = never published. */
  published?: PublishedState | null;
  /** The signed-in identity a publish is attributed to (edit page only). */
  publisher?: { name: string; handle: string | null } | null;
}

interface FormState {
  name: string;
  title: string;
  description: string;
  position: PersonaPosition;
  depth: number;
  role: PersonaRole;
  lorebook: string;
}

function initialState(p?: Persona): FormState {
  return {
    name: p?.name ?? "",
    title: p?.title ?? "",
    description: p?.description ?? "",
    position: (p?.position ?? PERSONA_POSITION.IN_PROMPT),
    depth: p?.depth ?? 2,
    role: (p?.role ?? PERSONA_ROLE.SYSTEM),
    lorebook: p?.lorebook ?? "",
  };
}

export function PersonaForm({ persona, isDefault, published, publisher }: PersonaFormProps) {
  const router = useRouter();
  const [form, setForm] = useState<FormState>(() => initialState(persona));
  const [makeDefault, setMakeDefault] = useState(Boolean(isDefault));
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(
    persona?.avatarPath ?? null
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const isEdit = Boolean(persona);
  // Publishing snapshots the SAVED row, so unsaved edits gate the publish CTA.
  // Same shape on both sides (initialState builds each), so JSON compare is exact.
  const dirty =
    avatarFile !== null || JSON.stringify(form) !== JSON.stringify(initialState(persona));

  function update<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function onAvatarPick(file: File | null) {
    setAvatarFile(file);
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setAvatarPreview(reader.result as string);
    reader.readAsDataURL(file);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!form.name.trim()) {
      setError("Name is required.");
      return;
    }
    setSubmitting(true);
    try {
      const payload = {
        name: form.name.trim(),
        title: form.title.trim(),
        description: form.description,
        position: Number(form.position) as PersonaPosition,
        depth: Math.max(0, Math.floor(Number(form.depth) || 0)),
        role: Number(form.role) as PersonaRole,
        lorebook: form.lorebook.trim(),
      };
      const url = persona ? personaApi(persona.id) : PERSONAS_API;
      const method = isEdit ? "PUT" : "POST";
      const data = await apiSend(method, url, payload, PersonaResponseSchema);
      const saved = data.persona;

      if (avatarFile) {
        const fd = new FormData();
        fd.append("avatar", avatarFile);
        await apiSend("POST", personaAvatarApi(saved.id), fd);
      }

      // Best-effort activation — never block navigation on it.
      if (makeDefault) {
        await apiSend("PUT", PERSONA_ACTIVE_API, {
          defaultId: saved.id,
          activeId: saved.id,
        }).catch(() => {});
      } else if (!isEdit) {
        // On first create, activate it so the user sees an effect immediately.
        await apiSend("PUT", PERSONA_ACTIVE_API, { activeId: saved.id }).catch(() => {});
      }

      router.push("/personas");
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Network error");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
    <form onSubmit={submit} className="space-y-8">
      <section className="space-y-4 rounded-xl border bg-card p-6">
        <h2 className="text-lg font-semibold">Identity</h2>

        <div className="flex flex-wrap items-center gap-6">
          <Avatar className="h-24 w-24">
            {avatarPreview ? (
              <AvatarImage src={avatarPreview} alt={form.name || "persona"} />
            ) : null}
            <AvatarFallback>
              {form.name.slice(0, 2).toUpperCase() || "?"}
            </AvatarFallback>
          </Avatar>
          <div className="flex flex-col gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => onAvatarPick(e.target.files?.[0] ?? null)}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
            >
              {avatarPreview ? "Replace avatar" : "Upload avatar"}
            </Button>
            <span className="text-xs text-muted-foreground">
              PNG / JPG / WebP, up to 5 MB.
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Name">
            <Input
              value={form.name}
              onChange={(e) => update("name", e.target.value)}
              placeholder="e.g. Alex"
              autoCapitalize="words"
              required
            />
          </Field>
          <Field label="Title (optional)">
            <Input
              value={form.title}
              onChange={(e) => update("title", e.target.value)}
              placeholder="e.g. The Cartographer"
              autoCapitalize="words"
            />
          </Field>
        </div>

        <Field label="Description">
          <Textarea
            value={form.description}
            onChange={(e) => update("description", e.target.value)}
            placeholder="What should characters know about you? Use {{user}} for your name and {{char}} for the character."
            rows={6}
          />
          <div className="flex justify-end">
            <CharCount value={form.description} />
          </div>
        </Field>
      </section>

      <section className="space-y-4 rounded-xl border bg-card p-6">
        <h2 className="text-lg font-semibold">Prompt injection</h2>
        <p className="text-sm text-muted-foreground">
          Where your description appears in the prompt that goes to the model. Matches
          SillyTavern's persona description positions.
        </p>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Position">
            <Select
              value={String(form.position)}
              onChange={(e) =>
                update("position", Number(e.target.value) as PersonaPosition)
              }
            >
              <option value={PERSONA_POSITION.IN_PROMPT}>
                In Story String / Prompt
              </option>
              <option value={PERSONA_POSITION.TOP_AN}>Top of Author's Note</option>
              <option value={PERSONA_POSITION.BOTTOM_AN}>
                Bottom of Author's Note
              </option>
              <option value={PERSONA_POSITION.AT_DEPTH}>At depth in chat</option>
              <option value={PERSONA_POSITION.NONE}>None (don't inject)</option>
            </Select>
          </Field>
          <Field label="Depth (for At-Depth)">
            <Input
              type="number"
              inputMode="numeric"
              min={0}
              value={form.depth}
              onChange={(e) => update("depth", Number(e.target.value))}
              disabled={form.position !== PERSONA_POSITION.AT_DEPTH}
            />
          </Field>
          <Field label="Role (for At-Depth)">
            <Select
              value={String(form.role)}
              onChange={(e) =>
                update("role", Number(e.target.value) as PersonaRole)
              }
              disabled={form.position !== PERSONA_POSITION.AT_DEPTH}
            >
              <option value={PERSONA_ROLE.SYSTEM}>system</option>
              <option value={PERSONA_ROLE.USER}>user</option>
              <option value={PERSONA_ROLE.ASSISTANT}>assistant</option>
            </Select>
          </Field>
          <Field label="Lorebook (name or filename)">
            <Input
              value={form.lorebook}
              onChange={(e) => update("lorebook", e.target.value)}
              placeholder="Optional — this book's entries join the prompt while this persona is active"
            />
          </Field>
        </div>
      </section>

      <section className="space-y-3 rounded-xl border bg-card p-6">
        <h2 className="text-lg font-semibold">Default persona</h2>
        <p className="text-sm text-muted-foreground">
          The default persona is preselected in new chats.
        </p>
        <Checkbox
          label="Use as default persona"
          checked={makeDefault}
          onChange={setMakeDefault}
        />
      </section>

      {error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      ) : null}

      <div className="flex items-center justify-end gap-3">
        <Link href="/personas">
          <Button type="button" variant="ghost">
            Cancel
          </Button>
        </Link>
        <Button type="submit" disabled={submitting}>
          {submitting ? "Saving…" : isEdit ? "Save changes" : "Create persona"}
        </Button>
      </div>
    </form>

    {/* Outside the <form> so none of its buttons can ever submit it. */}
    {persona && publisher ? (
      <div className="mt-8">
        <PublishPersonaSection
          persona={persona}
          published={published ?? null}
          publisher={publisher}
          dirty={dirty}
        />
      </div>
    ) : null}
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <Label>{label}</Label>
      {children}
    </label>
  );
}

function Checkbox({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-4 w-4 rounded border-input bg-background accent-primary"
      />
      <span>{label}</span>
    </label>
  );
}
