// One version tag for the centralized prompt surface (audit item #5). Bump this
// on any DELIBERATE retune of a prompt in this module so a reader can correlate
// a behaviour change with a config version — the actual bytes are pinned by
// goldens (memory-tests / context-budget-tests / card-moderation.test), so a
// silent edit trips a test regardless; this tag is the human-facing marker.
export const PROMPTS_VERSION = "2026-07-07";
