"use client";

import { useRouter } from "next/navigation";
import { lorebookEditorUrl } from "@/lib/app-urls";
import { useState } from "react";
import { ApiError, apiSend } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { LOREBOOKS_API } from "@/lib/api-urls";
import { LorebookCreateResponseSchema } from "@/lib/validators";

export function NewLorebookForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [globallyEnabled, setGloballyEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError("Name is required.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const data = await apiSend(
        "POST",
        LOREBOOKS_API,
        { name, description, globallyEnabled },
        LorebookCreateResponseSchema,
      );
      router.push(lorebookEditorUrl(data.lorebook.id));
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Network error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5 rounded-xl border bg-card p-6">
      <div className="space-y-1.5">
        <Label>Name</Label>
        <Input value={name} onChange={(e) => setName(e.target.value)} required />
      </div>
      <div className="space-y-1.5">
        <Label>Description (optional)</Label>
        <Textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={3}
        />
      </div>
      <label className="flex items-center gap-2 pointer-coarse:min-h-11 text-sm">
        <input
          type="checkbox"
          checked={globallyEnabled}
          onChange={(e) => setGloballyEnabled(e.target.checked)}
          className="h-4 w-4 rounded border-input bg-background accent-primary"
        />
        <span>Inject on every chat (global)</span>
      </label>
      {error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      ) : null}
      <div className="flex justify-end">
        <Button type="submit" disabled={busy}>
          {busy ? "Creating…" : "Create lorebook"}
        </Button>
      </div>
    </form>
  );
}
