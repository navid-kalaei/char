import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getProvider } from "@/lib/connection/providers";
import { cn } from "@/lib/utils";
import type { useConnectionProfiles } from "@/lib/hooks/use-connection-profiles";

/**
 * The "Saved connections" card: the roster of named profiles with switch/
 * rename/delete, plus the "save current as a new connection" affordance.
 * Presentational — all state + operations come from useConnectionProfiles;
 * `onSaveNew` defers to the form's save() (which also persists the live key).
 */
export function SavedConnections({
  profiles: api,
  saving,
  canSave,
  namePlaceholder,
  onSaveNew,
}: {
  profiles: ReturnType<typeof useConnectionProfiles>;
  saving: boolean;
  canSave: boolean;
  namePlaceholder: string;
  onSaveNew: (name: string) => void;
}) {
  const {
    profiles,
    activeId,
    switching,
    naming,
    setNaming,
    newName,
    setNewName,
    renamingId,
    setRenamingId,
    renameValue,
    setRenameValue,
    switchToProfile,
    renameProfile,
    deleteProfile,
  } = api;

  return (
    <section className="space-y-4 rounded-xl border bg-card p-6">
      <header className="space-y-1">
        <h2 className="text-lg font-semibold">Saved connections</h2>
        <p className="text-sm text-muted-foreground">
          Save a provider + model as a named connection, then switch between them in one
          tap — here or from the model picker in the chat header.
        </p>
      </header>
      <div className="space-y-2">
        {profiles.map((p) => {
          const active = p.id === activeId;
          const prov = getProvider(p.connection.source);
          if (renamingId === p.id) {
            return (
              <form
                key={p.id}
                className="flex items-center gap-2 rounded-md border px-3 py-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  renameProfile(p.id, renameValue);
                }}
              >
                <Input
                  value={renameValue}
                  autoFocus
                  onChange={(e) => setRenameValue(e.target.value)}
                />
                <Button type="submit" size="sm">
                  Save
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setRenamingId(null)}>
                  Cancel
                </Button>
              </form>
            );
          }
          return (
            <div
              key={p.id}
              className={cn(
                // Wraps below `sm`: the switch button takes the whole first
                // line, so name and model aren't squeezed to a letter each by
                // the Active chip and the two actions.
                "flex flex-wrap items-center gap-x-2 rounded-md border px-3 py-2",
                active && "border-primary/50 bg-primary/5"
              )}
            >
              <button
                type="button"
                onClick={() => switchToProfile(p)}
                disabled={switching === p.id || active}
                className="flex min-h-9 min-w-0 flex-1 basis-full items-center gap-x-2 gap-y-0.5 text-left disabled:cursor-default max-sm:flex-wrap sm:basis-0"
              >
                {/* Phones: the name gets its own line — beside the meta it truncated to "DeepSeek: DeepSe…" (M-17). */}
                <span className="truncate text-sm font-medium max-sm:basis-full">{p.name}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {prov?.label ?? p.connection.source} · {p.connection.model}
                </span>
                {active ? (
                  <span className="shrink-0 rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-[11px] text-primary">
                    Active
                  </span>
                ) : switching === p.id ? (
                  <span className="shrink-0 text-[11px] text-muted-foreground">Switching…</span>
                ) : null}
              </button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="ml-auto"
                onClick={() => {
                  setRenamingId(p.id);
                  setRenameValue(p.name);
                }}
              >
                Rename
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => deleteProfile(p.id)}
                disabled={profiles.length === 1}
              >
                Delete
              </Button>
            </div>
          );
        })}
      </div>
      {naming ? (
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            onSaveNew(newName);
          }}
        >
          <Input
            value={newName}
            autoFocus
            placeholder={namePlaceholder}
            onChange={(e) => setNewName(e.target.value)}
          />
          <Button type="submit" size="sm" disabled={saving || !canSave}>
            {saving ? "Saving…" : "Save as new"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setNaming(false);
              setNewName("");
            }}
          >
            Cancel
          </Button>
        </form>
      ) : (
        <Button type="button" variant="outline" size="sm" onClick={() => setNaming(true)}>
          + Save current as a new connection
        </Button>
      )}
    </section>
  );
}
