"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { apiSend, ApiError } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import {
  MAX_FILES_PER_REQUEST,
  MAX_FILE_BYTES,
  LIMIT_LABELS,
} from "@/lib/chat-import/limits";

// The caps shown here are IMPORTED from the same module the server enforces them
// with — never re-typed. A client-side check is a courtesy (fail fast, don't make the
// user upload 40 MB to be told no); the server re-checks every one of them.

interface AnalyzedFile {
  sha256: string;
  filename: string;
  status: "ready" | "unresolved" | "skipped";
  title?: string;
  messageCount?: number;
  userMessageCount?: number;
  hiddenCount?: number;
  firstAt?: number;
  lastAt?: number;
  skippedLines?: number;
  droppedExtras?: boolean;
  characterName?: string | null;
  matchedLineageId?: string | null;
  reason?: string;
  detail?: string;
}

interface CharacterOption {
  lineageId: string;
  name: string;
}

interface AnalysisResult {
  files: AnalyzedFile[];
  characters: CharacterOption[];
}

type CommitOutcome =
  | { filename: string; ok: true; chatId: string; lineageId: string; messageCount: number }
  | { filename: string; ok: false; error: string };

/**
 * Every state this screen can be in — as one union, so an impossible combination
 * (reviewing AND committing) cannot be represented.
 */
type Phase =
  | { kind: "idle" }
  | { kind: "analyzing"; count: number }
  | { kind: "review"; result: AnalysisResult }
  | { kind: "committing" }
  | { kind: "done"; results: CommitOutcome[] }
  | { kind: "error"; message: string };

function formatDate(ms: number | undefined): string {
  if (!ms || !Number.isFinite(ms)) return "—";
  return new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function ChatImportPanel({ onGoToCharacters }: { onGoToCharacters: () => void }) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [dragOver, setDragOver] = useState(false);
  // The chosen character per file, keyed by the server's digest. Seeded from the
  // server's auto-match when the review model arrives.
  const [choices, setChoices] = useState<Record<string, string>>({});
  // The actual File objects, held so COMMIT can re-send the very same bytes. Index
  // aligns with the analyzed rows (the server preserves upload order).
  const filesRef = useRef<File[]>([]);

  async function analyze(list: File[]) {
    if (list.length === 0) return;
    if (list.length > MAX_FILES_PER_REQUEST) {
      setPhase({ kind: "error", message: `Too many files at once — the limit is ${LIMIT_LABELS.files}.` });
      return;
    }
    const tooBig = list.find((f) => f.size > MAX_FILE_BYTES);
    if (tooBig) {
      setPhase({ kind: "error", message: `"${tooBig.name}" is too large — the limit is ${LIMIT_LABELS.fileBytes}.` });
      return;
    }

    filesRef.current = list;
    setPhase({ kind: "analyzing", count: list.length });
    const form = new FormData();
    for (const f of list) form.append("files", f);
    try {
      const result = await apiSend<AnalysisResult>("POST", "/api/chats/import/analyze", form);
      const seeded: Record<string, string> = {};
      for (const f of result.files) {
        if (f.matchedLineageId) seeded[f.sha256] = f.matchedLineageId;
      }
      setChoices(seeded);
      setPhase({ kind: "review", result });
    } catch (err) {
      setPhase({
        kind: "error",
        message: err instanceof ApiError ? err.message : "Couldn't read those files.",
      });
    }
  }

  async function commit(result: AnalysisResult) {
    const selections = result.files
      .filter((f) => f.status !== "skipped")
      .map((f) => ({ sha256: f.sha256, lineageId: choices[f.sha256] ?? "" }))
      .filter((s) => s.lineageId);
    if (selections.length === 0) return;

    const chosen = new Set(selections.map((s) => s.sha256));
    // Re-send ONLY the files being imported — same bytes, matched by index to the row.
    const keep = result.files
      .map((f, i) => ({ f, file: filesRef.current[i] }))
      .filter(({ f, file }) => file && chosen.has(f.sha256));

    setPhase({ kind: "committing" });
    const form = new FormData();
    for (const { file } of keep) if (file) form.append("files", file);
    form.append("selections", JSON.stringify({ selections }));

    try {
      const res = await apiSend<{ results: CommitOutcome[] }>("POST", "/api/chats/import/commit", form);
      const ok = res.results.filter((r) => r.ok);
      // One chat imported → drop the user straight into it. That's the whole point.
      if (ok.length === 1 && ok[0]?.ok) {
        const only = ok[0];
        router.push(`/chat/${encodeURIComponent(only.lineageId)}/${encodeURIComponent(only.chatId)}`);
        return;
      }
      setPhase({ kind: "done", results: res.results });
      router.refresh();
    } catch (err) {
      setPhase({
        kind: "error",
        message: err instanceof ApiError ? err.message : "Import failed. Nothing was saved.",
      });
    }
  }

  function reset() {
    filesRef.current = [];
    setChoices({});
    setPhase({ kind: "idle" });
  }

  // ── Review table ──────────────────────────────────────────────────────────
  if (phase.kind === "review" || phase.kind === "committing") {
    const result = phase.kind === "review" ? phase.result : null;
    if (!result) {
      return (
        <p className="rounded-xl border bg-card p-6 text-sm text-muted-foreground" role="status">
          Importing…
        </p>
      );
    }
    return (
      <ReviewTable
        result={result}
        choices={choices}
        onChoose={(sha, lineageId) => setChoices((c) => ({ ...c, [sha]: lineageId }))}
        onCancel={reset}
        onConfirm={() => void commit(result)}
        onGoToCharacters={onGoToCharacters}
      />
    );
  }

  if (phase.kind === "done") {
    return <DoneSummary results={phase.results} onReset={reset} />;
  }

  // ── Drop zone (idle / analyzing / error) ──────────────────────────────────
  const busy = phase.kind === "analyzing";
  return (
    <div className="space-y-4">
      <DropZone
        busy={busy}
        dragOver={dragOver}
        setDragOver={setDragOver}
        onFiles={(list) => void analyze(list)}
      />
      {busy ? (
        <p className="rounded-xl border bg-card px-4 py-3 text-sm" role="status">
          Reading {phase.count} file{phase.count === 1 ? "" : "s"}…
        </p>
      ) : null}
      {phase.kind === "error" ? (
        <p
          className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
          role="alert"
        >
          {phase.message}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        In SillyTavern: open a chat → <span className="font-medium">Manage chat files</span> →{" "}
        <span className="font-medium">Export</span> → <span className="font-medium">JSONL</span>. Group chats and
        plain-text exports aren&apos;t supported. Images and reasoning blocks aren&apos;t imported.
      </p>
    </div>
  );
}

function DropZone({
  busy,
  dragOver,
  setDragOver,
  onFiles,
}: {
  busy: boolean;
  dragOver: boolean;
  setDragOver: (v: boolean) => void;
  onFiles: (files: File[]) => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  return (
    <label
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const list = Array.from(e.dataTransfer.files ?? []);
        if (list.length) onFiles(list);
      }}
      className={cn(
        "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border px-6 py-12 text-center transition-colors",
        dragOver && "border-ring bg-accent/50",
        busy && "pointer-events-none opacity-60"
      )}
    >
      <span className="text-sm font-medium">Drop your SillyTavern chat files here</span>
      <span className="text-xs text-muted-foreground">
        or click to browse — .jsonl, up to {LIMIT_LABELS.files}
      </span>
      <input
        ref={inputRef}
        type="file"
        accept=".jsonl"
        multiple
        className="hidden"
        disabled={busy}
        onChange={(e) => {
          const list = Array.from(e.target.files ?? []);
          if (list.length) onFiles(list);
          e.target.value = "";
        }}
      />
    </label>
  );
}

function ReviewTable({
  result,
  choices,
  onChoose,
  onCancel,
  onConfirm,
  onGoToCharacters,
}: {
  result: AnalysisResult;
  choices: Record<string, string>;
  onChoose: (sha: string, lineageId: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
  onGoToCharacters: () => void;
}) {
  const options = result.characters.map((c) => ({ id: c.lineageId, name: c.name }));
  const importable = result.files.filter((f) => f.status !== "skipped");
  const skipped = result.files.filter((f) => f.status === "skipped");
  // Derived during render — never mirrored into state.
  const readyCount = importable.filter((f) => choices[f.sha256]).length;
  const anyDropped = importable.some((f) => f.droppedExtras);

  // The dead end: they have chats to import but no character to attach them to.
  if (importable.length > 0 && result.characters.length === 0) {
    return (
      <div className="space-y-4">
        <p
          className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm"
          role="alert"
        >
          <span className="font-medium">You need the character first.</span> A chat has to belong to one of your
          characters — a SillyTavern <code>.jsonl</code> only contains the conversation, not the character card. Import
          the card, then come back and drop these chats again.
        </p>
        <div className="flex gap-2">
          <Button onClick={onGoToCharacters}>Import a character card</Button>
          <Button variant="ghost" onClick={onCancel}>
            Back
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h2 className="text-lg font-medium">Review before importing</h2>
        <p className="text-sm text-muted-foreground">
          Nothing is saved until you confirm. Pick which character each chat belongs to.
        </p>
      </div>

      {/* Mobile: cards. Desktop: table. (The usage-table convention.) */}
      <ul className="space-y-3 lg:hidden">
        {importable.map((f) => (
          <li key={f.sha256} className="space-y-2 rounded-xl border bg-card p-3">
            <div className="text-sm font-medium">{f.title}</div>
            <div className="text-xs text-muted-foreground">
              {f.messageCount} messages · {formatDate(f.firstAt)} → {formatDate(f.lastAt)}
            </div>
            <CharacterPicker file={f} options={options} choices={choices} onChoose={onChoose} />
            <RowNotes file={f} />
          </li>
        ))}
      </ul>

      {importable.length > 0 ? (
        <div className="hidden overflow-x-auto lg:block">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                <th scope="col" className="py-2 pr-4 font-medium">Chat</th>
                <th scope="col" className="py-2 pr-4 font-medium">Messages</th>
                <th scope="col" className="py-2 pr-4 font-medium">Dates</th>
                <th scope="col" className="py-2 font-medium">Character</th>
              </tr>
            </thead>
            <tbody>
              {importable.map((f) => (
                <tr key={f.sha256} className="border-b align-top last:border-0">
                  <td className="py-3 pr-4">
                    <div className="font-medium">{f.title}</div>
                    <RowNotes file={f} />
                  </td>
                  <td className="py-3 pr-4 tabular-nums text-muted-foreground">{f.messageCount}</td>
                  <td className="py-3 pr-4 whitespace-nowrap text-muted-foreground">
                    {formatDate(f.firstAt)} → {formatDate(f.lastAt)}
                  </td>
                  <td className="w-64 py-3">
                    <CharacterPicker file={f} options={options} choices={choices} onChoose={onChoose} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {skipped.length > 0 ? (
        <div className="space-y-2 rounded-xl border bg-muted/40 p-4">
          <h3 className="text-sm font-medium">
            {skipped.length} file{skipped.length === 1 ? "" : "s"} can&apos;t be imported
          </h3>
          <ul className="space-y-1.5">
            {skipped.map((f) => (
              <li key={f.sha256} className="text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{f.filename}</span> — {f.detail}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {anyDropped ? (
        <p className="text-xs text-muted-foreground" role="status">
          Note: images, reasoning blocks and model metadata (SillyTavern&apos;s <code>extra</code> fields) are not
          imported. The conversation itself — including swipes and hidden messages — comes over intact.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={onConfirm} disabled={readyCount === 0}>
          {readyCount === 0
            ? "Pick a character to continue"
            : `Import ${readyCount} chat${readyCount === 1 ? "" : "s"}`}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function CharacterPicker({
  file,
  options,
  choices,
  onChoose,
}: {
  file: AnalyzedFile;
  options: Array<{ id: string; name: string }>;
  choices: Record<string, string>;
  onChoose: (sha: string, lineageId: string) => void;
}) {
  const value = choices[file.sha256] ?? "";
  // A native <select>, NOT the ModelSelect combobox: ModelSelect renders the raw
  // `value` as its trigger label (for a model, the id IS the display string), which
  // for a character would show a bare lineage UUID. A user picks from their own
  // handful of characters, so a native select is the right tool anyway — it shows the
  // name, and it's keyboard- and mobile-accessible for free.
  const labelId = `character-for-${file.sha256.slice(0, 12)}`;
  return (
    <div className="space-y-1">
      <label htmlFor={labelId} className="sr-only">
        Character for {file.title ?? file.filename}
      </label>
      <Select
        id={labelId}
        value={value}
        onChange={(e) => onChoose(file.sha256, e.target.value)}
        aria-invalid={!value}
      >
        <option value="">Choose a character…</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </Select>
      {!value ? (
        <p className="text-xs text-amber-600 dark:text-amber-500" role="alert">
          {file.characterName
            ? `No character named “${file.characterName}” — pick one.`
            : "Couldn’t tell who this chat is with — pick one."}
        </p>
      ) : null}
    </div>
  );
}

function RowNotes({ file }: { file: AnalyzedFile }) {
  const notes: string[] = [];
  if (file.hiddenCount) notes.push(`${file.hiddenCount} hidden`);
  if (file.skippedLines) notes.push(`${file.skippedLines} unreadable line${file.skippedLines === 1 ? "" : "s"} skipped`);
  if (notes.length === 0) return null;
  return <p className="mt-0.5 text-xs text-muted-foreground">{notes.join(" · ")}</p>;
}

function DoneSummary({ results, onReset }: { results: CommitOutcome[]; onReset: () => void }) {
  const ok = results.filter((r): r is Extract<CommitOutcome, { ok: true }> => r.ok);
  const failed = results.filter((r): r is Extract<CommitOutcome, { ok: false }> => !r.ok);
  return (
    <div className="space-y-4">
      <div
        className={cn(
          "rounded-xl border px-4 py-3 text-sm",
          ok.length > 0
            ? "border-emerald-500/40 bg-emerald-500/10"
            : "border-destructive/40 bg-destructive/10 text-destructive"
        )}
        role={ok.length > 0 ? "status" : "alert"}
      >
        <span className="font-medium">
          {ok.length} of {results.length} imported
        </span>
        {failed.length > 0 ? ` · ${failed.length} skipped` : null}
      </div>

      {ok.length > 0 ? (
        <ul className="space-y-1.5">
          {ok.map((r) => (
            <li key={r.chatId} className="text-sm">
              <a
                className="font-medium underline underline-offset-4"
                href={`/chat/${encodeURIComponent(r.lineageId)}/${encodeURIComponent(r.chatId)}`}
              >
                {r.filename}
              </a>{" "}
              <span className="text-muted-foreground">— {r.messageCount} messages</span>
            </li>
          ))}
        </ul>
      ) : null}

      {failed.length > 0 ? (
        <ul className="space-y-1.5 rounded-xl border bg-muted/40 p-4">
          {failed.map((r) => (
            <li key={r.filename} className="text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{r.filename}</span> — {r.error}
            </li>
          ))}
        </ul>
      ) : null}

      <Button variant="ghost" onClick={onReset}>
        Import more
      </Button>
    </div>
  );
}
