"use client";

import { useCallback, useEffect, useState } from "react";
import {
  BookOpen,
  Brain,
  Check,
  ChevronRight,
  Clapperboard,
  MapPin,
  PauseCircle,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { MemoryBackfillPanel } from "@/components/memory-backfill-panel";
import { apiGet, apiSend, ApiError } from "@/lib/api-client";
import {
  MemoryViewSchema,
  MemoryEntityResponseSchema,
  type MemoryEntityDTO,
  type MemoryViewDTO,
  type SceneDTO,
  type AuthoredLoreViewDTO,
  type AuthoredLoreBookDTO,
  type AuthoredLoreEntryDTO,
} from "@/lib/validators";
import { cn } from "@/lib/utils";

// In-chat "Memory" surface (P4): the dynamic per-chat entity store rendered as
// plain language — Cast / Places / Facts, each with three actions (pin · edit ·
// forget) and a "save as character" promotion for cast. A right-side slide-over
// (mirrors the chat history drawer's CSS pattern, anchored right); full-width on
// mobile. Capture happens elsewhere (per-message "Remember", "(remember: …)", and
// select-text) — this panel manages what's been remembered.
//
// The response shapes (MemoryView / the authored-lore view) live in
// `@/lib/validators` so the fetches here validate at the boundary instead of
// casting; the authored lore itself is fetched by the parent (chat-panel) and
// passed in, since the same data drives the header's "Lore (N)" badge. Editing
// authored lore stays in the character editor.

interface Props {
  chatId: string;
  /** lineageId — used to link to the character's editor for managing lore. */
  characterId: string;
  open: boolean;
  onClose: () => void;
  /** Bump to force a re-fetch (e.g. after an external "Remember this" capture). */
  refreshKey: number;
  /** Authored lore for this chat's character (read-only), or null while loading. */
  lore: AuthoredLoreViewDTO | null;
  /** The lore fetch FAILED — render the retry banner, never a silent "no lore". */
  loreError: boolean;
  /** Re-runs the parent's lore fetch. Resolves when the retry settles. */
  onRetryLore: () => Promise<unknown>;
}

const EMPTY: MemoryViewDTO = {
  cast: [],
  places: [],
  facts: [],
  autoExtractionPaused: false,
  memoryEnabled: true,
  scene: null,
};

export function MemoryDrawer({
  chatId,
  characterId,
  open,
  onClose,
  refreshKey,
  lore,
  loreError,
  onRetryLore,
}: Props) {
  const router = useRouter();
  const [view, setView] = useState<MemoryViewDTO>(EMPTY);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const base = `/api/chat-sessions/${encodeURIComponent(chatId)}/memory`;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setView(await apiGet(base, MemoryViewSchema, { cache: "no-store" }));
    } catch {
      setError("Could not load memory. Try reopening.");
    } finally {
      setLoading(false);
    }
  }, [base]);

  // Fetch when the drawer opens (and whenever an external capture bumps the key).
  // load() flips `loading` synchronously, which is the intended data-fetch sync —
  // not a derived-state cascade. (Same accepted exception as character-form.tsx.)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (open) void load();
  }, [open, refreshKey, load]);

  // Escape closes — matches the app's hand-rolled modal convention.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // Pin / edit / forget / promote all used to swallow a failed response entirely
  // (`if (res.ok) …`), leaving the drawer silently stale. api-client throws an
  // ApiError carrying the server's message, so a failure lands in the same `error`
  // slot a failed load does. (load() clears it again on the next success.)
  function fail(err: unknown, fallback: string) {
    setError(err instanceof ApiError ? err.message : fallback);
  }

  async function patch(id: string, body: Record<string, unknown>) {
    try {
      await apiSend("PATCH", `${base}/${encodeURIComponent(id)}`, body, MemoryEntityResponseSchema);
      await load();
    } catch (err) {
      fail(err, "Couldn’t save that change. Try again.");
    }
  }
  async function forget(id: string) {
    try {
      await apiSend("DELETE", `${base}/${encodeURIComponent(id)}`);
      await load();
    } catch (err) {
      fail(err, "Couldn’t forget that. Try again.");
    }
  }
  async function promote(id: string) {
    try {
      await apiSend("POST", `${base}/${encodeURIComponent(id)}/promote`, undefined, MemoryEntityResponseSchema);
      await load();
      router.refresh(); // a new character now exists in the library
    } catch (err) {
      fail(err, "Couldn’t save that as a character. Try again.");
    }
  }
  // Scene overrides (roadmap P2) — a PATCH appends a user-origin snapshot; the
  // presence gate reads it on the very next turn.
  async function patchScene(body: Record<string, unknown>) {
    try {
      await apiSend("PATCH", `${base}/scene`, body);
      await load();
    } catch (err) {
      fail(err, "Couldn’t update the scene. Try again.");
    }
  }
  // Present/absent chips on Cast. Client-side matching is a trimmed
  // case-insensitive compare (not the server's normName) — a leading-article
  // mismatch can mis-render a chip until the next extraction reconciles; cosmetic.
  const presentKeys = new Set((view.scene?.present ?? []).map((n) => n.trim().toLowerCase()));
  function togglePresent(name: string) {
    const scene = view.scene;
    if (!scene) return;
    const key = name.trim().toLowerCase();
    const next = presentKeys.has(key)
      ? scene.present.filter((n) => n.trim().toLowerCase() !== key)
      : [...scene.present, name];
    void patchScene({ present: next });
  }

  // Force one extraction pass over the unprocessed window on demand (3.4). Off the
  // reply path (its own request); the endpoint returns the fresh view, and — since
  // a manual pass bypasses the breaker — a success also clears any paused state.
  async function updateNow() {
    setUpdating(true);
    setUpdateError(null);
    try {
      setView(await apiSend("POST", `${base}/extract`, undefined, MemoryViewSchema));
    } catch (err) {
      setUpdateError(
        err instanceof ApiError && err.status === 409
          ? "Memory is turned off — enable it in Settings → Character memory."
          : "Couldn’t update memory. Try again."
      );
    } finally {
      setUpdating(false);
    }
  }

  const total = view.cast.length + view.places.length + view.facts.length;
  const loreBooks = (lore?.books ?? []).filter((b) => b.entries.length > 0);
  const loreCount = lore?.entryCount ?? 0;
  // A failed lore load must not read as "nothing yet" in the summary either — it
  // says so, and the section below offers the retry.
  const headerSummary =
    total === 0 && loreCount === 0 && !loreError
      ? "nothing yet"
      : [
          total > 0 ? `${total} remembered` : null,
          loreError ? "lore unavailable" : loreCount > 0 ? `${loreCount} lore` : null,
        ]
          .filter(Boolean)
          .join(" · ");

  return (
    <>
      {open ? (
        <div className="fixed inset-0 z-40 bg-black/70 backdrop-blur-xs" onClick={onClose} aria-hidden />
      ) : null}
      <aside
        // Right slide-over: off-canvas overlay on every size (full-width on
        // phones), driven by `open`. Mirrors the history drawer's CSS approach.
        aria-label="Memory"
        aria-hidden={!open}
        className={cn(
          "fixed inset-y-0 right-0 z-50 flex w-full max-w-sm flex-col overflow-y-auto border-l bg-background shadow-xl transition-transform duration-200",
          "pb-[max(1rem,env(safe-area-inset-bottom))]",
          open ? "translate-x-0" : "translate-x-full"
        )}
      >
        <header className="sticky top-0 flex items-center gap-2 border-b bg-background/95 px-4 py-3 backdrop-blur">
          <Brain className="h-4 w-4 text-primary" />
          <span className="text-sm font-semibold">{"Memory"}</span>
          <span className="text-xs text-muted-foreground">{headerSummary}</span>
          <IconButton aria-label="Close memory" className="ml-auto" onClick={onClose}>
            <X className="h-4 w-4" />
          </IconButton>
        </header>

        <div className="flex flex-col gap-5 px-4 py-4">
          <AuthoredLoreSection
            books={loreBooks}
            characterId={characterId}
            loreError={loreError}
            onRetryLore={onRetryLore}
          />

          {/* Only renders on a chat with unprocessed history — i.e. an imported one. */}
          {view.memoryEnabled ? <MemoryBackfillPanel chatId={chatId} refreshKey={refreshKey} /> : null}

          {view.autoExtractionPaused ? (
            <div
              role="status"
              className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300"
            >
              <PauseCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <p>
                {"Automatic memory updates are paused — recent attempts to read this chat kept failing. " +
                  "Editing an earlier message resumes them, and you can still add memories by hand."}
              </p>
            </div>
          ) : null}

          {view.memoryEnabled ? (
            <div className="flex flex-col gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={updateNow}
                disabled={updating}
                className="w-full"
              >
                <RefreshCw className={cn("h-4 w-4", updating && "animate-spin")} aria-hidden />
                {updating ? "Updating…" : "Update memory now"}
              </Button>
              {updateError ? (
                <p className="text-xs text-destructive">{updateError}</p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {"Reads the latest messages and updates Cast · Places · Facts. Runs automatically as you chat."}
                </p>
              )}
            </div>
          ) : null}

          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          {loading && total === 0 ? (
            <p className="text-sm text-muted-foreground">{"Loading…"}</p>
          ) : total === 0 && !error ? (
            <p className="text-sm text-muted-foreground">
              {loreBooks.length > 0
                ? "Nothing remembered from this conversation yet. As you chat, people, places, and facts the story introduces show up here — separate from the authored lore above."
                : "Nothing remembered yet. As you chat, people, places, and facts show up here — or select text and choose “Remember this.”"}
            </p>
          ) : null}

          {view.memoryEnabled ? <SceneSection scene={view.scene} onSave={patchScene} /> : null}

          <Section title="Cast" icon={<Users className="h-3.5 w-3.5" />} items={view.cast}
            onPin={(id, p) => patch(id, { pinned: p })}
            onSave={(id, b) => patch(id, b)}
            onForget={forget}
            onPromote={promote}
            // Chips only when a present list EXISTS: an empty list means the
            // presence gate fails open (everyone counts as present), so an
            // "away" chip there would contradict the actual gate. The list gets
            // established by extraction or the (scene:) verb.
            isPresent={presentKeys.size > 0 ? (name) => presentKeys.has(name.trim().toLowerCase()) : undefined}
            onTogglePresent={presentKeys.size > 0 ? togglePresent : undefined}
          />
          <Section title="Places" icon={<MapPin className="h-3.5 w-3.5" />} items={view.places}
            onPin={(id, p) => patch(id, { pinned: p })}
            onSave={(id, b) => patch(id, b)}
            onForget={forget}
          />
          <Section title="Facts" icon={<Brain className="h-3.5 w-3.5" />} items={view.facts}
            onPin={(id, p) => patch(id, { pinned: p })}
            onSave={(id, b) => patch(id, b)}
            onForget={forget}
          />
        </div>
      </aside>
    </>
  );
}

// Read-only authored-lore section, rendered above the dynamic Cast/Places/Facts.
// Visually distinct from auto-memory: a book icon, a "from the character" cue,
// no per-item actions (read-only), and a "Manage in editor →" escape hatch.
//
// A FAILED load is its own state: the same "Couldn’t load… / Retry" affordance the
// connection page uses (audit #26) — text-destructive marks a genuine failure, and
// the section renders even with zero books, because "we couldn't read the lore" is
// not "this character has none".
function AuthoredLoreSection({
  books,
  characterId,
  loreError,
  onRetryLore,
}: {
  books: AuthoredLoreBookDTO[];
  characterId: string;
  loreError: boolean;
  onRetryLore: () => Promise<unknown>;
}) {
  const [retrying, setRetrying] = useState(false);

  async function retry() {
    setRetrying(true);
    try {
      await onRetryLore();
    } finally {
      setRetrying(false);
    }
  }

  if (loreError) {
    return (
      <section className="rounded-lg border border-dashed bg-muted/30 p-3">
        <div className="mb-1 flex items-center gap-1.5">
          <BookOpen className="h-3.5 w-3.5 text-muted-foreground" />
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {"Authored lore"}
          </h3>
        </div>
        <div role="alert" aria-live="polite" className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm text-destructive">{"Couldn’t load authored lore."}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={retry}
            disabled={retrying}
            aria-label="Retry loading authored lore"
          >
            {retrying ? "Retrying…" : "Retry"}
          </Button>
        </div>
      </section>
    );
  }
  if (books.length === 0) return null;
  return (
    <section className="rounded-lg border border-dashed bg-muted/30 p-3">
      <div className="mb-1 flex items-center gap-1.5">
        <BookOpen className="h-3.5 w-3.5 text-muted-foreground" />
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {"Authored lore"}
        </h3>
        <Link
          href={`/characters/${encodeURIComponent(characterId)}/edit`}
          className="ml-auto text-xs font-medium text-primary hover:underline"
        >
          {"Manage in editor →"}
        </Link>
      </div>
      <p className="mb-2.5 text-xs text-muted-foreground">
        {"What the character was written to know — injected as canon in every reply."}
      </p>
      <div className="space-y-3">
        {books.map((book) => (
          <div key={book.id}>
            <p className="mb-1 flex items-center gap-1.5 text-xs font-medium">
              <span className="truncate">{book.name}</span>
              {book.globallyEnabled ? (
                <span className="shrink-0 rounded-full bg-muted px-1.5 text-[10px] text-muted-foreground">
                  {"global"}
                </span>
              ) : null}
            </p>
            <ul className="space-y-1">
              {book.entries.map((entry) => (
                <AuthoredLoreItem key={entry.id} entry={entry} />
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

function AuthoredLoreItem({ entry }: { entry: AuthoredLoreEntryDTO }) {
  const title = entry.title.trim() || "Untitled entry";
  const keyHint = entry.constant
    ? "always on"
    : entry.keys.length > 0
      ? entry.keys.slice(0, 4).join(", ")
      : "no keywords";
  return (
    <li>
      <details className="group rounded-md border bg-card px-2 py-1.5">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs">
          <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
          <span className={cn("truncate font-medium", !entry.enabled && "text-muted-foreground line-through")}>
            {title}
          </span>
          {entry.constant ? (
            <Sparkles className="h-3 w-3 shrink-0 text-primary" aria-label="Always included" />
          ) : null}
          {!entry.enabled ? (
            <span className="shrink-0 rounded-full bg-muted px-1.5 text-[10px] text-muted-foreground">
              {"off"}
            </span>
          ) : null}
          <span className="ml-auto shrink-0 truncate text-[10px] text-muted-foreground">{keyHint}</span>
        </summary>
        {entry.content.trim() ? (
          <p className="mt-1.5 whitespace-pre-wrap border-t pt-1.5 text-xs text-muted-foreground">
            {entry.content}
          </p>
        ) : (
          <p className="mt-1.5 border-t pt-1.5 text-xs italic text-muted-foreground">{"(no text)"}</p>
        )}
      </details>
    </li>
  );
}

// The tracked scene (roadmap P2) — where the story currently is and who's there.
// Read view + an inline edit form (the same interaction pattern as MemoryItem).
// Rendered even when null: "no scene yet" with a set-scene affordance, so the
// feature is discoverable before the extractor first writes one.
function SceneSection({
  scene,
  onSave,
}: {
  scene: SceneDTO | null;
  onSave: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [location, setLocation] = useState("");
  const [time, setTime] = useState("");
  const [inProgress, setInProgress] = useState("");

  function begin() {
    setLocation(scene?.location ?? "");
    setTime(scene?.time ?? "");
    setInProgress(scene?.inProgress ?? "");
    setEditing(true);
  }
  async function save() {
    // Explicit "" clears a field server-side; present list is untouched here
    // (the Cast chips own it).
    await onSave({ location: location.trim(), time: time.trim(), inProgress: inProgress.trim() });
    setEditing(false);
  }

  return (
    <section>
      <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        <Clapperboard className="h-3.5 w-3.5" />
        <span>{"Scene"}</span>
      </h3>
      {editing ? (
        <div className="rounded-lg border bg-card p-2.5">
          <Input
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            placeholder="Location (e.g. the lighthouse, upper gallery)"
            className="mb-1.5 h-8"
          />
          <Input
            value={time}
            onChange={(e) => setTime(e.target.value)}
            placeholder="Time / atmosphere (optional)"
            className="mb-1.5 h-8"
          />
          <Input
            value={inProgress}
            onChange={(e) => setInProgress(e.target.value)}
            placeholder="In progress… (optional)"
            className="mb-2 h-8"
          />
          <div className="flex justify-end gap-1">
            <IconButton aria-label="Cancel scene edit" onClick={() => setEditing(false)}>
              <X className="h-4 w-4" />
            </IconButton>
            <IconButton aria-label="Save scene" onClick={save}>
              <Check className="h-4 w-4" />
            </IconButton>
          </div>
        </div>
      ) : scene ? (
        <div className="group rounded-lg border bg-card p-2.5">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1 text-xs text-muted-foreground">
              {scene.location ? (
                <p className="text-sm font-medium text-foreground">{scene.location}</p>
              ) : (
                <p className="text-sm italic">{"Location unknown"}</p>
              )}
              {scene.time ? <p className="mt-0.5">{scene.time}</p> : null}
              {scene.inProgress ? (
                <p className="mt-0.5">
                  {"In progress: "}
                  {scene.inProgress}
                </p>
              ) : null}
              {scene.present.length > 0 ? (
                <p className="mt-0.5">
                  {"Present: "}
                  {scene.present.join(", ")}
                </p>
              ) : null}
              {scene.note ? <p className="mt-0.5 italic">{`Note: ${scene.note}`}</p> : null}
            </div>
            <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 pointer-coarse:opacity-100">
              <IconButton aria-label="Edit scene" title="Edit scene" onClick={begin}>
                <Pencil className="h-4 w-4" />
              </IconButton>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-dashed p-2.5">
          <p className="text-xs text-muted-foreground">
            {"No scene tracked yet — it fills in as you chat, or set it yourself. You can also type “(scene: …)” in the chat."}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={begin} className="shrink-0">
            {"Set scene"}
          </Button>
        </div>
      )}
    </section>
  );
}

interface SectionProps {
  title: string;
  icon: React.ReactNode;
  items: MemoryEntityDTO[];
  onPin: (id: string, pinned: boolean) => void;
  onSave: (id: string, body: Record<string, unknown>) => void;
  onForget: (id: string) => void;
  onPromote?: (id: string) => void;
  /** Scene presence (roadmap P2, Cast only): whether this name is in the tracked
   *  scene's present list. Undefined → no scene tracked → no chips. */
  isPresent?: (name: string) => boolean;
  onTogglePresent?: (name: string) => void;
}

function Section({ title, icon, items, onPin, onSave, onForget, onPromote, isPresent, onTogglePresent }: SectionProps) {
  if (items.length === 0) return null;
  return (
    <section>
      <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {icon}
        <span>{title}</span>
      </h3>
      <ul className="space-y-2">
        {items.map((e) => (
          <MemoryItem
            key={e.id}
            entity={e}
            onPin={onPin}
            onSave={onSave}
            onForget={onForget}
            onPromote={onPromote}
            present={isPresent ? isPresent(e.name) : undefined}
            onTogglePresent={onTogglePresent ? () => onTogglePresent(e.name) : undefined}
          />
        ))}
      </ul>
    </section>
  );
}

function MemoryItem({
  entity,
  onPin,
  onSave,
  onForget,
  onPromote,
  present,
  onTogglePresent,
}: {
  entity: MemoryEntityDTO;
  onPin: (id: string, pinned: boolean) => void;
  onSave: (id: string, body: Record<string, unknown>) => void;
  onForget: (id: string) => void;
  onPromote?: (id: string) => void;
  /** Roadmap P2 (Cast with a tracked scene only): in the scene's present list? */
  present?: boolean;
  onTogglePresent?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(entity.name);
  const [description, setDescription] = useState(entity.description);
  const [state, setState] = useState(entity.state);

  function begin() {
    setName(entity.name);
    setDescription(entity.description);
    setState(entity.state);
    setEditing(true);
  }
  function save() {
    onSave(entity.id, { name: name.trim() || entity.name, description, state });
    setEditing(false);
  }

  if (editing) {
    return (
      <li className="rounded-lg border bg-card p-2.5">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" className="mb-1.5 h-8" />
        <Textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="What to remember"
          rows={2}
          className="mb-1.5 min-h-[44px] text-sm"
        />
        <Input
          value={state}
          onChange={(e) => setState(e.target.value)}
          placeholder="Currently… (optional)"
          className="mb-2 h-8"
        />
        <div className="flex justify-end gap-1">
          <IconButton aria-label="Cancel" onClick={() => setEditing(false)}>
            <X className="h-4 w-4" />
          </IconButton>
          <IconButton aria-label="Save" onClick={save}>
            <Check className="h-4 w-4" />
          </IconButton>
        </div>
      </li>
    );
  }

  return (
    <li className="group rounded-lg border bg-card p-2.5">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-sm font-medium">
            {entity.pinned ? <Pin className="h-3 w-3 shrink-0 text-primary" aria-label="Pinned" /> : null}
            <span className="truncate">{entity.name}</span>
            {entity.promotedTo ? (
              <span className="shrink-0 rounded-full bg-muted px-1.5 text-[10px] text-muted-foreground">
                {"saved"}
              </span>
            ) : null}
            {onTogglePresent ? (
              // Presence chip (roadmap P2): the manual override for the presence
              // gate — toggles this cast member in/out of the scene's present list.
              <button
                type="button"
                onClick={onTogglePresent}
                title={present ? "In the scene — click to mark away" : "Away — click to mark present"}
                className={cn(
                  "shrink-0 rounded-full border px-1.5 text-[10px] transition-colors",
                  present
                    ? "border-primary/40 bg-primary/10 text-primary"
                    : "border-transparent bg-muted text-muted-foreground"
                )}
              >
                {present ? "present" : "away"}
              </button>
            ) : null}
          </p>
          {entity.description ? (
            <p className="mt-0.5 whitespace-pre-wrap text-xs text-muted-foreground">{entity.description}</p>
          ) : null}
          {entity.state ? (
            <p className="mt-0.5 text-xs italic text-muted-foreground">
              {"Currently: "}
              {entity.state}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 pointer-coarse:opacity-100">
          {onPromote && !entity.promotedTo ? (
            <IconButton aria-label="Save as character" title="Save as character" onClick={() => onPromote(entity.id)}>
              <UserPlus className="h-4 w-4" />
            </IconButton>
          ) : null}
          <IconButton
            aria-label={entity.pinned ? "Unpin" : "Pin (never forget)"}
            title={entity.pinned ? "Unpin" : "Pin (never forget)"}
            onClick={() => onPin(entity.id, !entity.pinned)}
          >
            {entity.pinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}
          </IconButton>
          <IconButton aria-label="Edit" title="Edit" onClick={begin}>
            <Pencil className="h-4 w-4" />
          </IconButton>
          <IconButton aria-label="Forget" title="Forget" onClick={() => onForget(entity.id)}>
            <Trash2 className="h-4 w-4" />
          </IconButton>
        </div>
      </div>
    </li>
  );
}
