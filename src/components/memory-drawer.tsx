"use client";

import { useCallback, useEffect, useState } from "react";
import { characterEditorUrl } from "@/lib/app-urls";
import { useIsClient } from "usehooks-ts";
import {
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  MoreHorizontal,
  MapPin,
  PauseCircle,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Sparkles,
  Trash2,
  UserPlus,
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
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import { useLongPress } from "@/lib/hooks/use-long-press";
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
import { BottomSheet, DrawerHandle } from "@/components/ui/drawer";
import { factFromText } from "@/lib/memory/remember-fact";
import {
  chatMemoryApi,
  chatMemoryEntityApi,
  chatMemoryExtractApi,
  chatMemoryPromoteApi,
  chatMemorySceneApi,
} from "@/lib/api-urls";

// In-chat "Memory" surface, revised per Nav Hi-Fi 4e/4f: live memory first
// (Scene as a tinted card, then Pinned, then Cast open / Places / Facts
// collapsed with counts), authored lore demoted to one collapsed footer row,
// and "update memory now" a quiet footer link. Desktop is a right-hand panel
// that starts BELOW the chat header with no scrim (the chat stays readable —
// chat-panel provides the positioning context and keeps the memory button
// visible as the toggle); mobile takes the whole screen, ✕ leads the header.
// Row actions collapse to pin · edit · ⋯ on hover (fine pointers) and to a
// long-press bottom sheet on touch, matching the message-row pattern.
//
// The response shapes (MemoryView / the authored-lore view) live in
// `@/lib/validators` so the fetches here validate at the boundary instead of
// casting; the authored lore itself is fetched by the parent (chat-panel) and
// passed in, since the same data drives the header brain button's dot. Editing
// authored lore stays in the character editor.

interface Props {
  chatRef: string;
  /** lineageId — used to link to the character's editor for managing lore. */
  /** Humane URL ref (short id) — what the editor link emits. */
  characterRef: string;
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
  /** Every view the drawer loads is handed up, so the header's live count and
   *  scene chip (audit H6/H7) follow edits made in here without a refetch. */
  onView?: (view: MemoryViewDTO) => void;
  /** The parent's already-loaded view: shown until the drawer's own fetch
   *  lands, so opening it doesn't flash "No scene tracked yet" + "Loading…". */
  initialView?: MemoryViewDTO;
}

const EMPTY: MemoryViewDTO = {
  cast: [],
  places: [],
  facts: [],
  autoExtractionPaused: false,
  memoryEnabled: true,
  scene: null,
};

/** ⌕ appears "once it's big" (4e) — below this many entries search is noise. */
const SEARCH_MIN_ENTRIES = 8;

const SECTION_LABEL =
  "text-[10px] font-semibold uppercase tracking-[0.09em] text-muted-foreground";

export function MemoryDrawer({
  chatRef,
  characterRef,
  open,
  onClose,
  refreshKey,
  lore,
  loreError,
  onRetryLore,
  onView,
  initialView,
}: Props) {
  const router = useRouter();
  const coarse = useCoarsePointer();
  const [loadedView, setView] = useState<MemoryViewDTO | null>(null);
  const view = loadedView ?? initialView ?? EMPTY;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  // 4e §3: Cast open by default, Places/Facts collapsed with counts.
  const [castOpen, setCastOpen] = useState(true);
  const [placesOpen, setPlacesOpen] = useState(false);
  const [factsOpen, setFactsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Inline edit is drawer-level state so the long-press sheet can start it.
  const [editingId, setEditingId] = useState<string | null>(null);
  // Which entity the touch action sheet is open for (coarse pointers only).
  const [sheetFor, setSheetFor] = useState<MemoryEntityDTO | null>(null);
  // The header row's two forms (audit M4) — the buttons that make the typed
  // "(remember: …)" / "(scene: …)" verbs discoverable where there is no hint line.
  const [remembering, setRemembering] = useState(false);
  const [sceneEditing, setSceneEditing] = useState(false);
  const base = chatMemoryApi(chatRef);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const v = await apiGet(base, MemoryViewSchema, { cache: "no-store" });
      setView(v);
      onView?.(v);
    } catch {
      setError("Could not load memory. Try reopening.");
    } finally {
      setLoading(false);
    }
  }, [base, onView]);

  // Fetch when the drawer opens (and whenever an external capture bumps the key).
  // load() flips `loading` synchronously, which is the intended data-fetch sync —
  // not a derived-state cascade. (Same accepted exception as character-form.tsx.)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (open) void load();
  }, [open, refreshKey, load]);

  // Escape closes — matches the app's hand-rolled modal convention. The row
  // action sheet is above the drawer, so it takes the Escape first.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (sheetFor) setSheetFor(null);
      else onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose, sheetFor]);

  // Pin / edit / forget / promote all used to swallow a failed response entirely
  // (`if (res.ok) …`), leaving the drawer silently stale. api-client throws an
  // ApiError carrying the server's message, so a failure lands in the same `error`
  // slot a failed load does. (load() clears it again on the next success.)
  function fail(err: unknown, fallback: string) {
    setError(err instanceof ApiError ? err.message : fallback);
  }

  async function patch(ref: string, body: Record<string, unknown>) {
    try {
      await apiSend("PATCH", chatMemoryEntityApi(chatRef, ref), body, MemoryEntityResponseSchema);
      await load();
    } catch (err) {
      fail(err, "Couldn’t save that change. Try again.");
    }
  }
  async function forget(ref: string) {
    try {
      await apiSend("DELETE", chatMemoryEntityApi(chatRef, ref));
      await load();
    } catch (err) {
      fail(err, "Couldn’t forget that. Try again.");
    }
  }
  async function promote(ref: string) {
    try {
      await apiSend("POST", chatMemoryPromoteApi(chatRef, ref), undefined, MemoryEntityResponseSchema);
      await load();
      router.refresh(); // a new character now exists in the library
    } catch (err) {
      fail(err, "Couldn’t save that as a character. Try again.");
    }
  }
  // Scene overrides (roadmap P2) — a PATCH appends a user-origin snapshot; the
  // presence gate reads it on the very next turn.
  // The Remember form: the same POST (and the same name heuristic) as the
  // selection toolbar and the "(remember: …)" verb. A failure keeps the form
  // open with the text intact.
  async function remember(text: string) {
    const body = factFromText(text);
    if (!body) return;
    try {
      await apiSend("POST", base, body);
      setRemembering(false);
      await load();
    } catch (err) {
      fail(err, "Couldn’t remember that. Try again.");
    }
  }
  async function patchScene(body: Record<string, unknown>) {
    try {
      await apiSend("PATCH", chatMemorySceneApi(chatRef), body);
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
      const v = await apiSend("POST", chatMemoryExtractApi(chatRef), undefined, MemoryViewSchema);
      setView(v);
      onView?.(v);
    } catch (err) {
      setUpdateError(
        err instanceof ApiError && err.status === 409
          ? "Memory is turned off — enable it in Settings → Character memory."
          : // 402 out of credit / 429 too often (billing audit F5): the server's copy says what to do.
            err instanceof ApiError && (err.status === 402 || err.status === 429)
            ? err.message
            : "Couldn’t update memory. Try again."
      );
    } finally {
      setUpdating(false);
    }
  }

  const total = view.cast.length + view.places.length + view.facts.length;
  const loreBooks = (lore?.books ?? []).filter((b) => b.entries.length > 0);

  const q = query.trim().toLowerCase();
  const matches = (e: MemoryEntityDTO) =>
    !q ||
    [e.name, e.description, e.state, ...e.aliases].some((s) =>
      s.toLowerCase().includes(q)
    );
  const cast = view.cast.filter(matches);
  const places = view.places.filter(matches);
  const facts = view.facts.filter(matches);
  // 4e §2: pinned entries are always sent, so they surface first regardless of
  // type. Their home sections still list them (with the pin state visible).
  const pinned = [...cast, ...places, ...facts].filter((e) => e.pinned);

  if (!open) return null;

  const itemProps = {
    coarse,
    onPin: (ref: string, p: boolean) => void patch(ref, { pinned: p }),
    onSave: (ref: string, body: Record<string, unknown>) => void patch(ref, body),
    onForget: (ref: string) => void forget(ref),
    editingId,
    onBeginEdit: setEditingId,
    onEndEdit: () => setEditingId(null),
    onOpenSheet: setSheetFor,
  };

  return (
    <aside
      aria-label="Memory"
      role="dialog"
      className={cn(
        "flex flex-col overflow-y-auto bg-background duration-200 animate-in fade-in",
        // 4f: mobile takes the whole screen — the chat header is gone, not
        // covered, so there is nothing behind to scrim.
        "max-lg:fixed max-lg:inset-0 max-lg:z-shell max-lg:slide-in-from-bottom-4",
        // 4e: desktop panel in the chat column, below the header (the parent
        // wrapper provides the positioning context), no scrim.
        "lg:absolute lg:inset-y-0 lg:right-0 lg:z-30 lg:w-[330px] lg:border-l lg:shadow-2xl lg:slide-in-from-right-8"
      )}
    >
      <header className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background/95 px-3.5 py-3 backdrop-blur">
        {/* ✕ leads on mobile (4f); on desktop it sits at the far end (4e). */}
        <IconButton aria-label="Close memory" className="-ml-1 lg:hidden" onClick={onClose}>
          <X className="h-4 w-4" />
        </IconButton>
        <Brain className="h-4 w-4 text-primary" />
        <span className="text-sm font-semibold">{"Memory"}</span>
        <span className="ml-auto flex items-center gap-0.5">
          {total >= SEARCH_MIN_ENTRIES ? (
            <IconButton
              aria-label="Search memory"
              aria-expanded={searchOpen}
              onClick={() => {
                setSearchOpen((v) => !v);
                setQuery("");
              }}
            >
              <Search className="h-4 w-4" />
            </IconButton>
          ) : null}
          <IconButton aria-label="Close memory" className="max-lg:hidden" onClick={onClose}>
            <X className="h-4 w-4" />
          </IconButton>
        </span>
      </header>

      {/* Audit M4: the typed memory verbs as buttons. Phones have no composer
          hint line, so without these "(remember: …)" is an incantation. */}
      {view.memoryEnabled ? (
        <div className="flex items-center gap-2 border-b px-3.5 py-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={remembering}
            onClick={() => setRemembering((v) => !v)}
            className="pointer-coarse:h-11"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden /> {"Remember"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={sceneEditing}
            onClick={() => setSceneEditing(true)}
            className="pointer-coarse:h-11"
          >
            <MapPin className="h-3.5 w-3.5" aria-hidden /> {"Set scene"}
          </Button>
        </div>
      ) : null}

      <div className="flex flex-1 flex-col px-3.5 py-3.5">
        {remembering ? <RememberForm onSave={remember} onCancel={() => setRemembering(false)} /> : null}

        {searchOpen ? (
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search memory…"
            className="mb-3 h-8"
            autoFocus
          />
        ) : null}

        {error ? <p className="mb-3 text-sm text-destructive">{error}</p> : null}
        {loading && total === 0 ? (
          <p className="mb-3 text-sm text-muted-foreground">{"Loading…"}</p>
        ) : total === 0 && !error ? (
          <p className="mb-3 text-sm text-muted-foreground">
            {loreBooks.length > 0
              ? "Nothing remembered from this conversation yet. As you chat, people, places, and facts the story introduces show up here — separate from the character's authored lore below."
              : "Nothing remembered yet. As you chat, people, places, and facts show up here — or select text and choose “Remember this.”"}
          </p>
        ) : null}

        {view.memoryEnabled ? (
          <SceneCard
            scene={view.scene}
            onSave={patchScene}
            editing={sceneEditing}
            onEditingChange={setSceneEditing}
          />
        ) : null}

        {pinned.length > 0 ? (
          <>
            <div className="mb-1.5 mt-4 flex items-baseline gap-2">
              <h3 className={SECTION_LABEL}>{"Pinned"}</h3>
              <span className="text-[10px] text-muted-foreground/70">{"always sent"}</span>
            </div>
            <ul className="space-y-1">
              {pinned.map((e) => (
                <li
                  key={`pin-${e.id}`}
                  className="flex items-baseline gap-2 rounded-lg border px-2.5 py-2 text-[13px] text-foreground/90"
                >
                  <Pin className="h-3 w-3 shrink-0 self-center text-warning" aria-hidden />
                  <span className="truncate">{e.name}</span>
                </li>
              ))}
            </ul>
          </>
        ) : null}

        {/* Touch has no hover cluster: the row actions live behind long-press,
            which nothing else on screen admits to. Gated on the same `coarse`
            that arms the gesture, so the hint never promises a dead press. */}
        {coarse && cast.length + places.length + facts.length > 0 ? (
          <p className="mt-4 text-[11px] text-muted-foreground">
            {"Press and hold a memory to pin, edit or forget it."}
          </p>
        ) : null}
        <MemorySection
          title="Cast"
          items={cast}
          open={castOpen || !!q}
          onToggle={() => setCastOpen((v) => !v)}
          canPromote
          onPromote={(id) => void promote(id)}
          // Chips only when a present list EXISTS: an empty list means the
          // presence gate fails open (everyone counts as present), so an
          // "away" chip there would contradict the actual gate. The list gets
          // established by extraction or the (scene:) verb.
          isPresent={presentKeys.size > 0 ? (name) => presentKeys.has(name.trim().toLowerCase()) : undefined}
          onTogglePresent={presentKeys.size > 0 ? togglePresent : undefined}
          {...itemProps}
        />
        <MemorySection
          title="Places"
          items={places}
          open={placesOpen || !!q}
          onToggle={() => setPlacesOpen((v) => !v)}
          {...itemProps}
        />
        <MemorySection
          title="Facts"
          items={facts}
          open={factsOpen || !!q}
          onToggle={() => setFactsOpen((v) => !v)}
          {...itemProps}
        />

        {/* Footer (4e §5): authored lore as one collapsed row, the update
            action as a quiet text link, and the paused/backfill notices inline
            under it instead of above the content. */}
        <div className="mt-5 flex flex-col gap-2.5 border-t pt-3">
          <AuthoredLoreFooter
            books={loreBooks}
            characterRef={characterRef}
            loreError={loreError}
            onRetryLore={onRetryLore}
          />
          {view.memoryEnabled ? (
            <p className="text-center text-[11px] text-muted-foreground">
              {"Updates as you chat · "}
              <button
                type="button"
                onClick={updateNow}
                disabled={updating}
                className="text-foreground/80 underline-offset-2 hover:underline disabled:opacity-60"
              >
                {updating ? "updating…" : "update now"}
              </button>
            </p>
          ) : null}
          {updateError ? (
            <p className="text-center text-xs text-destructive">{updateError}</p>
          ) : null}
          {view.autoExtractionPaused ? (
            <div
              role="status"
              className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs text-warning"
            >
              <PauseCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <p>
                {"Automatic memory updates are paused — recent attempts to read this chat kept failing. " +
                  "Editing an earlier message resumes them, and you can still add memories by hand."}
              </p>
            </div>
          ) : null}
          {/* Only renders on a chat with unprocessed history — i.e. an imported one. */}
          {view.memoryEnabled ? <MemoryBackfillPanel chatRef={chatRef} refreshKey={refreshKey} /> : null}
        </div>
      </div>

      <RowActionSheet
        entity={sheetFor}
        canPromote={sheetFor != null && view.cast.some((e) => e.id === sheetFor.id)}
        onClose={() => setSheetFor(null)}
        onPin={(e) => void patch(e.ref, { pinned: !e.pinned })}
        onEdit={(e) => setEditingId(e.id)}
        onPromote={(e) => void promote(e.ref)}
        onForget={(e) => void forget(e.ref)}
      />
    </aside>
  );
}

// The tracked scene (roadmap P2), promoted to a primary-tinted card at the top
// (4e §1) — it answers "where are we", with the present cast as chips inline.
// Read view + an inline edit form; rendered even when null ("no scene yet")
// so the feature is discoverable before the extractor first writes one.
// The editing flag lives in the drawer so the header's "Set scene" row (M4) can
// open this same form; the fields seed on the closed→editing transition during
// render (the MemoryItem pattern), whichever door opened it.
function SceneCard({
  scene,
  onSave,
  editing,
  onEditingChange: setEditing,
}: {
  scene: SceneDTO | null;
  onSave: (body: Record<string, unknown>) => Promise<void>;
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
}) {
  const [location, setLocation] = useState("");
  const [time, setTime] = useState("");
  const [inProgress, setInProgress] = useState("");
  const [wasEditing, setWasEditing] = useState(editing);
  if (editing !== wasEditing) {
    setWasEditing(editing);
    if (editing) {
      setLocation(scene?.location ?? "");
      setTime(scene?.time ?? "");
      setInProgress(scene?.inProgress ?? "");
    }
  }

  function begin() {
    setEditing(true);
  }
  async function save() {
    // Explicit "" clears a field server-side; present list is untouched here
    // (the Cast chips own it).
    await onSave({ location: location.trim(), time: time.trim(), inProgress: inProgress.trim() });
    setEditing(false);
  }

  if (editing) {
    return (
      <div className="rounded-md border border-primary/30 bg-primary/5 p-2.5">
        <Input
          value={location}
          onChange={(e) => setLocation(e.target.value)}
          placeholder="Location (e.g. the lighthouse, upper gallery)"
          aria-label="Scene location"
          className="mb-1.5 h-8"
          autoFocus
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
    );
  }

  if (!scene) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-md border border-dashed border-primary/30 p-2.5">
        <p className="text-xs text-muted-foreground">
          {"No scene tracked yet — it fills in as you chat, or set it yourself. You can also type “(scene: …)” in the chat."}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={begin} className="shrink-0">
          {"Set scene"}
        </Button>
      </div>
    );
  }

  return (
    <div className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2.5">
      <div className="flex items-baseline gap-2">
        <h3 className="text-[10px] font-semibold uppercase tracking-[0.09em] text-primary">
          {"Scene"}
        </h3>
        <IconButton
          aria-label="Edit scene"
          title="Edit scene"
          onClick={begin}
          className="ml-auto h-6 w-6 self-center"
        >
          <Pencil className="h-3.5 w-3.5" />
        </IconButton>
      </div>
      {scene.location ? (
        <p className="text-[13px] text-foreground">{scene.location}</p>
      ) : (
        <p className="text-[13px] italic text-muted-foreground">{"Location unknown"}</p>
      )}
      {scene.time ? <p className="mt-0.5 text-xs text-muted-foreground">{scene.time}</p> : null}
      {scene.inProgress ? (
        <p className="mt-0.5 text-xs text-muted-foreground">
          {"In progress: "}
          {scene.inProgress}
        </p>
      ) : null}
      {scene.note ? (
        <p className="mt-0.5 text-xs italic text-muted-foreground">{`Note: ${scene.note}`}</p>
      ) : null}
      {scene.present.length > 0 ? (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {scene.present.map((name) => (
            <span
              key={name}
              className="rounded-full bg-online/15 px-2.5 py-0.5 text-[10.5px] text-online"
            >
              {name}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** The drawer's "Remember" form (M4) — the button twin of "(remember: …)". */
function RememberForm({
  onSave,
  onCancel,
}: {
  onSave: (text: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  async function save() {
    setSaving(true);
    try {
      await onSave(text);
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="mb-3 rounded-md border bg-card p-2.5">
      <Textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Something they should remember…"
        aria-label="What to remember"
        rows={2}
        className="mb-1.5 min-h-[44px]"
        autoFocus
      />
      <p className="mb-2 text-[11px] text-muted-foreground">
        {"Saved as a fact. You can also type “(remember: …)” in the chat."}
      </p>
      <div className="flex justify-end gap-1">
        <IconButton aria-label="Cancel remember" onClick={onCancel}>
          <X className="h-4 w-4" />
        </IconButton>
        <IconButton aria-label="Save memory" onClick={save} disabled={saving || !text.trim()}>
          <Check className="h-4 w-4" />
        </IconButton>
      </div>
    </div>
  );
}

interface ItemCallbacks {
  coarse: boolean;
  /** These carry the entity's humane SHORT ref — the id the API addresses
   *  (§10 A2). `onBeginEdit` below is the exception: it is local editing state,
   *  compared against `entity.id`, and never reaches a request. */
  onPin: (ref: string, pinned: boolean) => void;
  onSave: (ref: string, body: Record<string, unknown>) => void;
  onForget: (ref: string) => void;
  editingId: string | null;
  onBeginEdit: (id: string) => void;
  onEndEdit: () => void;
  onOpenSheet: (e: MemoryEntityDTO) => void;
}

interface SectionProps extends ItemCallbacks {
  title: string;
  items: MemoryEntityDTO[];
  open: boolean;
  onToggle: () => void;
  canPromote?: boolean;
  onPromote?: (ref: string) => void;
  /** Scene presence (roadmap P2, Cast only): whether this name is in the tracked
   *  scene's present list. Undefined → no scene tracked → no chips. */
  isPresent?: (name: string) => boolean;
  onTogglePresent?: (name: string) => void;
}

/** A collapsible group header (count + chevron, 4e §3) over the entity list. */
function MemorySection({
  title,
  items,
  open,
  onToggle,
  canPromote,
  onPromote,
  isPresent,
  onTogglePresent,
  ...item
}: SectionProps) {
  if (items.length === 0) return null;
  return (
    <section>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="mb-1.5 mt-4 flex w-full items-baseline gap-2 text-left"
      >
        <h3 className={SECTION_LABEL}>{title}</h3>
        <span className="text-[10px] tabular-nums text-muted-foreground/70">{items.length}</span>
        {open ? (
          <ChevronDown className="ml-auto h-3.5 w-3.5 self-center text-muted-foreground" aria-hidden />
        ) : (
          <ChevronRight className="ml-auto h-3.5 w-3.5 self-center text-muted-foreground" aria-hidden />
        )}
      </button>
      {open ? (
        <ul className="space-y-1.5">
          {items.map((e) => (
            <MemoryItem
              key={e.id}
              entity={e}
              canPromote={canPromote}
              onPromote={onPromote}
              present={isPresent ? isPresent(e.name) : undefined}
              onTogglePresent={onTogglePresent ? () => onTogglePresent(e.name) : undefined}
              {...item}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function MemoryItem({
  entity,
  canPromote,
  onPromote,
  present,
  onTogglePresent,
  coarse,
  onPin,
  onSave,
  onForget,
  editingId,
  onBeginEdit,
  onEndEdit,
  onOpenSheet,
}: ItemCallbacks & {
  entity: MemoryEntityDTO;
  canPromote?: boolean;
  onPromote?: (ref: string) => void;
  /** Roadmap P2 (Cast with a tracked scene only): in the scene's present list? */
  present?: boolean;
  onTogglePresent?: () => void;
}) {
  const editing = editingId === entity.id;
  const [name, setName] = useState(entity.name);
  const [description, setDescription] = useState(entity.description);
  const [state, setState] = useState(entity.state);
  const [menuOpen, setMenuOpen] = useState(false);
  // Touch: row actions live in the long-press bottom sheet (4f), like messages.
  const longPress = useLongPress(() => onOpenSheet(entity), coarse && !editing);

  // Edit can be started from OUTSIDE (the long-press sheet sets editingId at
  // the drawer level), so the form fields sync on the closed→editing
  // transition during render — not only via a local begin().
  const [wasEditing, setWasEditing] = useState(editing);
  if (editing !== wasEditing) {
    setWasEditing(editing);
    if (editing) {
      setName(entity.name);
      setDescription(entity.description);
      setState(entity.state);
    }
  }

  function begin() {
    onBeginEdit(entity.id);
  }
  function save() {
    onSave(entity.ref, { name: name.trim() || entity.name, description, state });
    onEndEdit();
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
          className="mb-1.5 min-h-[44px]"
        />
        <Input
          value={state}
          onChange={(e) => setState(e.target.value)}
          placeholder="Currently… (optional)"
          className="mb-2 h-8"
        />
        <div className="flex justify-end gap-1">
          <IconButton aria-label="Cancel" onClick={onEndEdit}>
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
    <li
      className="group rounded-lg border bg-card px-2.5 py-2 pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none]"
      {...longPress}
    >
      <div className="flex items-baseline gap-1.5">
        <p className="flex min-w-0 items-baseline gap-1.5 text-sm font-medium">
          <span className="truncate">{entity.name}</span>
          {entity.promotedTo ? (
            <span className="shrink-0 rounded-full bg-muted px-1.5 text-[10px] text-muted-foreground">
              {"saved"}
            </span>
          ) : null}
          {onTogglePresent ? (
            // Presence chip (roadmap P2): the manual override for the presence
            // gate — toggles this cast member in/out of the scene's present list.
            // Green = presence (the --online token), muted = away (4e).
            <button
              type="button"
              onClick={onTogglePresent}
              title={present ? "In the scene — click to mark away" : "Away — click to mark present"}
              className={cn(
                "shrink-0 rounded-full px-2 py-px text-[9.5px] transition-colors",
                present ? "bg-online/15 text-online" : "bg-muted text-muted-foreground"
              )}
            >
              {present ? "here" : "away"}
            </button>
          ) : null}
        </p>
        {/* Hover cluster (4e §4): pin · edit · ⋯ — pin stays visible when
            pinned because it's a state, not just an action. Touch shows the
            pin state alone; everything else is behind long-press. */}
        <span className="ml-auto flex shrink-0 items-center gap-0.5 self-center">
          {coarse ? (
            entity.pinned ? (
              <Pin className="h-3.5 w-3.5 text-warning" aria-label="Pinned — always sent" />
            ) : null
          ) : (
            <>
              <IconButton
                aria-label={entity.pinned ? "Unpin" : "Pin (always send)"}
                title={entity.pinned ? "Unpin" : "Pin (always send)"}
                onClick={() => onPin(entity.ref, !entity.pinned)}
                className={cn(
                  "h-6 w-6 transition-opacity",
                  entity.pinned
                    ? "text-warning hover:text-warning"
                    : "opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
                )}
              >
                {entity.pinned ? <Pin className="h-3.5 w-3.5" /> : <PinOff className="h-3.5 w-3.5" />}
              </IconButton>
              <IconButton
                aria-label="Edit"
                title="Edit"
                onClick={begin}
                className="h-6 w-6 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
              >
                <Pencil className="h-3.5 w-3.5" />
              </IconButton>
              <span
                className={cn(
                  "relative transition-opacity",
                  menuOpen ? "opacity-100" : "opacity-0 focus-within:opacity-100 group-hover:opacity-100"
                )}
              >
                <IconButton
                  aria-label="More actions"
                  title="More actions"
                  aria-expanded={menuOpen}
                  onClick={() => setMenuOpen((v) => !v)}
                  className="h-6 w-6"
                >
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </IconButton>
                {menuOpen ? (
                  <>
                    <span
                      className="fixed inset-0 z-40"
                      onClick={() => setMenuOpen(false)}
                      aria-hidden
                    />
                    {/* z-layer-ok: relative to the drawer's own stacking context, only above its z-40 click-catcher */}
                    <span className="absolute right-0 top-full z-50 mt-1 flex w-44 flex-col rounded-md border bg-card p-1 text-[12.5px] shadow-lg">
                      {canPromote && !entity.promotedTo && onPromote ? (
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            onPromote(entity.ref);
                          }}
                          className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-foreground/90 hover:bg-accent"
                        >
                          <UserPlus className="h-3.5 w-3.5" /> {"Save as character"}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          onForget(entity.ref);
                        }}
                        className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-destructive hover:bg-destructive/10"
                      >
                        <Trash2 className="h-3.5 w-3.5" /> {"Forget this"}
                      </button>
                    </span>
                  </>
                ) : null}
              </span>
            </>
          )}
        </span>
      </div>
      {entity.description ? (
        <p className="mt-0.5 whitespace-pre-wrap text-xs text-muted-foreground">{entity.description}</p>
      ) : null}
      {entity.state ? (
        <p className="mt-0.5 text-xs italic text-muted-foreground">
          {"Currently: "}
          {entity.state}
        </p>
      ) : null}
    </li>
  );
}

/** Touch row actions (4f): a long-press bottom sheet with 44px labeled rows —
 *  the same pattern as message rows. Destructive last, tinted. */
function RowActionSheet({
  entity,
  canPromote,
  onClose,
  onPin,
  onEdit,
  onPromote,
  onForget,
}: {
  entity: MemoryEntityDTO | null;
  canPromote: boolean;
  onClose: () => void;
  onPin: (e: MemoryEntityDTO) => void;
  onEdit: (e: MemoryEntityDTO) => void;
  onPromote: (e: MemoryEntityDTO) => void;
  onForget: (e: MemoryEntityDTO) => void;
}) {
  const mounted = useIsClient();
  if (!mounted || !entity) return null;
  const row =
    "flex min-h-11 w-full items-center gap-3 rounded-md px-3 py-2.5 text-left text-sm";
  const run = (fn: (e: MemoryEntityDTO) => void) => () => {
    onClose();
    fn(entity);
  };
  return (
    <BottomSheet
      open
      onClose={onClose}
      aria-label={`${entity.name} — actions`}
      backdropClassName="bg-black/60"
      className="rounded-t-20 border-t bg-card p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-xl"
    >
        <DrawerHandle className="mb-1 mt-1 bg-muted" />
        <button type="button" className={row} onClick={run((e) => onPin(e))}>
          <Pin className={cn("h-4 w-4", entity.pinned ? "text-muted-foreground" : "text-warning")} />
          {entity.pinned ? "Unpin" : "Pin — always send"}
        </button>
        <button type="button" className={row} onClick={run((e) => onEdit(e))}>
          <Pencil className="h-4 w-4" /> {"Edit"}
        </button>
        {canPromote && !entity.promotedTo ? (
          <button type="button" className={row} onClick={run((e) => onPromote(e))}>
            <UserPlus className="h-4 w-4" /> {"Save as character"}
          </button>
        ) : null}
        <div className="my-1 border-t" />
        <button type="button" className={cn(row, "text-destructive")} onClick={run((e) => onForget(e))}>
          <Trash2 className="h-4 w-4" /> {"Forget this"}
        </button>
    </BottomSheet>
  );
}

// Authored lore, demoted to the footer as ONE collapsed row (4e §5): the book
// name (or "Authored lore" for several) with its entry count and a "from the
// character" cue. Expanding reveals the read-only books exactly as before,
// with the "Manage in editor →" escape hatch.
//
// A FAILED load stays its own state (audit #26): "we couldn't read the lore"
// is not "this character has none" — the row becomes a retry affordance.
function AuthoredLoreFooter({
  books,
  characterRef,
  loreError,
  onRetryLore,
}: {
  books: AuthoredLoreBookDTO[];
  characterRef: string;
  loreError: boolean;
  onRetryLore: () => Promise<unknown>;
}) {
  const [openList, setOpenList] = useState(false);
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
      <div
        role="alert"
        aria-live="polite"
        className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-dashed px-2.5 py-2"
      >
        <BookOpen className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="text-xs text-destructive">{"Couldn’t load authored lore."}</span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={retry}
          disabled={retrying}
          aria-label="Retry loading authored lore"
          className="ml-auto"
        >
          {retrying ? "Retrying…" : "Retry"}
        </Button>
      </div>
    );
  }
  if (books.length === 0) return null;

  const entryCount = books.reduce((n, b) => n + b.entries.length, 0);
  const first = books[0];
  const rowTitle = books.length === 1 && first ? first.name : "Lorebooks";

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpenList((v) => !v)}
        aria-expanded={openList}
        className="flex w-full items-baseline gap-1.5 rounded-lg border px-2.5 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-secondary/50"
      >
        {/* Muted, not the mock's violet ▤ — violet is reserved for remix + the
            AI wand (owner ruling on open question 6, step 2). */}
        <BookOpen className="h-3.5 w-3.5 shrink-0 self-center text-muted-foreground" aria-hidden />
        <span className="truncate font-medium text-foreground/85">{rowTitle}</span>
        <span className="shrink-0 whitespace-nowrap">{`· ${entryCount}, from the character`}</span>
        {openList ? (
          <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0 self-center" aria-hidden />
        ) : (
          <ChevronRight className="ml-auto h-3.5 w-3.5 shrink-0 self-center" aria-hidden />
        )}
      </button>
      {openList ? (
        <div className="mt-2 rounded-lg border border-dashed bg-muted/30 p-3">
          <p className="mb-2.5 flex items-center gap-2 text-xs text-muted-foreground">
            <span>{"What the character was written to know — read-only here."}</span>
            <Link
              href={characterEditorUrl(characterRef)}
              className="ml-auto shrink-0 font-medium text-primary hover:underline"
            >
              {"Manage in editor →"}
            </Link>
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
        </div>
      ) : null}
    </div>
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
