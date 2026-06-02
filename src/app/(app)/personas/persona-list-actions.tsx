"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";

export function PersonaListActions({
  id,
  isActive,
  isDefault,
}: {
  id: string;
  isActive: boolean;
  isDefault: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<null | "activate" | "default" | "delete">(null);

  async function call(path: string, body: unknown) {
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(data.error ?? `Request failed (${res.status})`);
    }
  }

  async function makeActive() {
    setBusy("activate");
    try {
      await call("/api/personas/active", { activeId: id });
      router.refresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(null);
    }
  }

  async function makeDefault() {
    setBusy("default");
    try {
      await call("/api/personas/active", { defaultId: id });
      router.refresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!confirm("Delete this persona?")) return;
    setBusy("delete");
    try {
      const res = await fetch(`/api/personas/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `Request failed (${res.status})`);
      }
      router.refresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-wrap gap-2">
      <Link href={`/personas/${id}`}>
        <Button variant="outline" size="sm">
          Edit
        </Button>
      </Link>
      {!isActive ? (
        <Button
          variant="secondary"
          size="sm"
          onClick={makeActive}
          disabled={busy !== null}
        >
          {busy === "activate" ? "…" : "Use this persona"}
        </Button>
      ) : null}
      {!isDefault ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={makeDefault}
          disabled={busy !== null}
        >
          {busy === "default" ? "…" : "Set as default"}
        </Button>
      ) : null}
      <Button
        variant="ghost"
        size="sm"
        onClick={remove}
        disabled={busy !== null}
        className="ml-auto text-destructive hover:bg-destructive/10 hover:text-destructive"
      >
        {busy === "delete" ? "…" : "Delete"}
      </Button>
    </div>
  );
}
