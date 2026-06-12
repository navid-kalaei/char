"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { DiscordNudge } from "@/components/discord-nudge";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

const SAFE_EXTS = [".png", ".json"];
const ADMIN_EXTS = [".yaml", ".yml", ".charx", ".byaf"];

type Status =
  | { kind: "idle" }
  | { kind: "uploading"; label: string }
  | { kind: "success"; characterId: string; fileName: string }
  | { kind: "error"; message: string };

export function ImportPanel({ allowUnsafeFormats = false }: { allowUnsafeFormats?: boolean }) {
  const acceptExts = allowUnsafeFormats ? [...SAFE_EXTS, ...ADMIN_EXTS] : SAFE_EXTS;
  const router = useRouter();
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [dragOver, setDragOver] = useState(false);
  const [url, setUrl] = useState("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pending = status.kind === "uploading";

  async function uploadFile(file: File) {
    setStatus({ kind: "uploading", label: `Uploading ${file.name}…` });
    const form = new FormData();
    form.append("file", file);
    try {
      const res = await fetch("/api/import/upload", { method: "POST", body: form });
      const data = (await res.json()) as {
        characterId?: string;
        fileName?: string;
        error?: string;
      };
      if (!res.ok || !data.characterId) {
        setStatus({
          kind: "error",
          message: data.error ?? `Upload failed (${res.status})`,
        });
        return;
      }
      setStatus({
        kind: "success",
        characterId: data.characterId,
        fileName: data.fileName ?? file.name,
      });
      router.refresh();
    } catch (err) {
      setStatus({
        kind: "error",
        message: err instanceof Error ? err.message : "Network error",
      });
    }
  }

  async function importUrl() {
    const target = url.trim();
    if (!target) return;
    setStatus({ kind: "uploading", label: `Fetching ${target}…` });
    try {
      const res = await fetch("/api/import/url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: target }),
      });
      const data = (await res.json()) as {
        characterId?: string;
        fileName?: string;
        error?: string;
      };
      if (!res.ok || !data.characterId) {
        setStatus({
          kind: "error",
          message: data.error ?? `Import failed (${res.status})`,
        });
        return;
      }
      setStatus({
        kind: "success",
        characterId: data.characterId,
        fileName: data.fileName ?? target,
      });
      setUrl("");
      router.refresh();
    } catch (err) {
      setStatus({
        kind: "error",
        message: err instanceof Error ? err.message : "Network error",
      });
    }
  }

  function onDrop(e: React.DragEvent<HTMLLabelElement>) {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void uploadFile(file);
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Upload a card file</CardTitle>
          <CardDescription>
            {allowUnsafeFormats
              ? "Drop a PNG character card (or JSON/YAML/CharX/BYAF export) here."
              : "Drop a PNG character card (or JSON export) here."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <label
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            className={cn(
              "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border px-6 py-12 text-center transition-colors",
              dragOver && "border-ring bg-accent/50",
              pending && "pointer-events-none opacity-60"
            )}
          >
            <span className="text-sm font-medium">
              Drop a character file here
            </span>
            <span className="text-xs text-muted-foreground">
              or click to browse — {acceptExts.join(", ")}
            </span>
            <input
              ref={fileInputRef}
              type="file"
              accept={acceptExts.join(",")}
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void uploadFile(file);
                e.target.value = "";
              }}
              disabled={pending}
            />
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Import from URL</CardTitle>
          <CardDescription>
            Paste a chub.ai, characterhub.org, janitorai, pygmalion.chat,
            aicharactercards.com, RisuAI, or Perchance link.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center gap-2">
            <Input
              type="url"
              placeholder="https://chub.ai/characters/..."
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void importUrl();
                }
              }}
              disabled={pending}
            />
            <Button onClick={importUrl} disabled={pending || !url.trim()}>
              Import
            </Button>
          </div>
        </CardContent>
      </Card>

      <StatusBanner status={status} />
    </div>
  );
}

function StatusBanner({ status }: { status: Status }) {
  if (status.kind === "idle") return null;
  if (status.kind === "uploading") {
    return (
      <div className="rounded-xl border bg-card px-4 py-3 text-sm text-muted-foreground">
        {status.label}
      </div>
    );
  }
  if (status.kind === "success") {
    return (
      <>
        <div className="flex items-center justify-between rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
          <span>Imported {status.fileName} successfully.</span>
          <a
            href={`/chat/${encodeURIComponent(status.characterId)}`}
            className="underline-offset-2 hover:underline"
          >
            Start chat →
          </a>
        </div>
        <DiscordNudge context="import" className="mt-3" />
      </>
    );
  }
  return (
    <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
      {status.message}
    </div>
  );
}
