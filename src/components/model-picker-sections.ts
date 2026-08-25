// The model-picker's list-building logic, lifted out of the component so it can
// be reasoned about — and tested — in isolation. Pure: given the loaded models,
// favorites, recents, and saved profiles, it returns the grouped section list the
// dialog renders. No React, no I/O.

import { PROVIDERS, getProvider, isManagedSource, MANAGED_SOURCE } from "@/lib/connection/providers";
import { sameModelRef, type ModelRef } from "@/lib/settings/settings-schema";
import type { ModelInfo } from "@/lib/validators";

// `ModelRef` is the stored favorites/recents shape — owned by the settings zod
// schema, re-exported here so the picker's consumers keep one import path.
export type { ModelRef };

export interface PickerProfile {
  id: string;
  name: string;
  source: string;
  model: string;
}

export interface SourceState {
  models: ModelInfo[];
  loading: boolean;
  error: boolean;
}

/** A keyboard-navigable result row. Either a saved profile or a (source, model) pick. */
export type Row =
  | { kind: "model"; key: string; source: string; model: string; name: string; version?: string }
  | { kind: "profile"; key: string; profileId: string; source: string; model: string; name: string };

export interface Section {
  key: string;
  label: string;
  /** Right-aligned hint (e.g. count) shown next to the section header. */
  hint?: string;
  rows: Row[];
}

/**
 * Build the section list (curated first, then one group per provider). When a
 * query is present, everything collapses into a single ranked "Results" group.
 */
export function buildSections({
  query,
  bySource,
  favorites,
  recents,
  profiles,
}: {
  query: string;
  bySource: Record<string, SourceState>;
  favorites: ModelRef[];
  recents: ModelRef[];
  profiles: PickerProfile[];
}): Section[] {
  const q = query.trim().toLowerCase();

  const isFavorite = (ref: ModelRef) => favorites.some((f) => sameModelRef(f, ref));
  // Favorites/recents are stored as bare (source, model) refs, so their display
  // fields come from the loaded catalog. Look the WHOLE ModelInfo up, not just
  // the name — a per-field lookup drops `version` on exactly those two sections.
  const infoFor = (source: string, model: string): ModelInfo =>
    bySource[source]?.models.find((m) => m.id === model) ?? { id: model };

  const modelRow = (source: string, m: ModelInfo): Row => ({
    kind: "model",
    key: `m:${source}:${m.id}`,
    source,
    model: m.id,
    name: m.name || m.id,
    version: m.version,
  });

  if (q) {
    // Flatten every loaded model + every profile into one matched list, ranked
    // so favorites and the managed catalog float above a big BYOK provider.
    const matches: { row: Row; rank: number }[] = [];
    const matchText = (text: string, label: string) =>
      text.toLowerCase().includes(q) || label.toLowerCase().includes(q);

    for (const [source, state] of Object.entries(bySource)) {
      const label = getProvider(source)?.label ?? source;
      for (const m of state.models) {
        // `version` joins the haystack so searching "0731" finds the variant it
        // distinguishes — it's the only thing telling two sibling models apart.
        if (!matchText(`${m.id} ${m.name ?? ""} ${m.version ?? ""}`, label)) continue;
        const fav = isFavorite({ source, model: m.id });
        const rank = (fav ? 0 : 2) + (isManagedSource(source) ? 0 : 1);
        matches.push({ row: modelRow(source, m), rank });
      }
    }
    for (const p of profiles) {
      const label = getProvider(p.source)?.label ?? p.source;
      if (!matchText(`${p.name} ${p.model}`, label)) continue;
      matches.push({
        row: { kind: "profile", key: `p:${p.id}`, profileId: p.id, source: p.source, model: p.model, name: p.name },
        rank: -1,
      });
    }
    // De-dupe identical (source, model) model rows that appear via two sources.
    const seen = new Set<string>();
    const rows = matches
      .sort((a, b) => a.rank - b.rank)
      .filter(({ row }) => (seen.has(row.key) ? false : (seen.add(row.key), true)))
      .map((m) => m.row);
    const CAP = 60;
    return [
      {
        key: "results",
        label: "Results",
        hint: rows.length > CAP ? `showing ${CAP} of ${rows.length} — refine search` : undefined,
        rows: rows.slice(0, CAP),
      },
    ];
  }

  const out: Section[] = [];

  if (favorites.length) {
    out.push({
      key: "favorites",
      label: "Favorites",
      rows: favorites.map((f) => modelRow(f.source, infoFor(f.source, f.model))),
    });
  }

  const freshRecents = recents.filter((r) => !isFavorite(r));
  if (freshRecents.length) {
    out.push({
      key: "recent",
      label: "Recent",
      rows: freshRecents.map((r) => modelRow(r.source, infoFor(r.source, r.model))),
    });
  }

  const char = bySource[MANAGED_SOURCE];
  if (char && (char.loading || char.models.length)) {
    out.push({
      key: "char",
      label: "Char — managed",
      hint: char.loading ? "loading…" : undefined,
      rows: char.models.map((m) => modelRow(MANAGED_SOURCE, m)),
    });
  }

  if (profiles.length) {
    out.push({
      key: "profiles",
      label: "Saved connections",
      rows: profiles.map((p) => ({
        kind: "profile" as const,
        key: `p:${p.id}`,
        profileId: p.id,
        source: p.source,
        model: p.model,
        name: p.name,
      })),
    });
  }

  // One section per other configured provider, in catalog order (char handled
  // above; popular providers already sort first in PROVIDERS).
  for (const provider of PROVIDERS) {
    if (provider.managed) continue;
    const state = bySource[provider.id];
    if (!state || (!state.loading && state.models.length === 0)) continue;
    out.push({
      key: `src:${provider.id}`,
      label: provider.label,
      hint: state.loading ? "loading…" : state.models.length > 1 ? `${state.models.length}` : undefined,
      rows: state.models.map((m) => modelRow(provider.id, m)),
    });
  }

  return out;
}
