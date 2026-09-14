// ONE derivation of a "remember this" capture → the POST …/memory body. Shared by
// the selection toolbar / "(remember: …)" verb (chat-panel) and the drawer's
// Remember form, so the name heuristic can't drift between doors. Pure and
// client-safe.
export function factFromText(text: string): { type: "fact"; name: string; description: string } | null {
  const clean = text.trim();
  if (!clean) return null;
  const name = clean.split(/\s+/).slice(0, 6).join(" ").slice(0, 60);
  return { type: "fact", name, description: clean };
}

/** The scene chip's one line ("Skerry Point lighthouse · night"), or null when the
 *  scene has neither a location nor a time — the chip is then absent, not empty. */
export function sceneLine(scene: { location?: string; time?: string } | null | undefined): string | null {
  const parts = [scene?.location, scene?.time].map((s) => s?.trim()).filter((s): s is string => !!s);
  return parts.length > 0 ? parts.join(" · ") : null;
}
