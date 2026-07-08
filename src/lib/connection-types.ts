// Shared UI types for the connection form and its hooks (OAuth, test/probe,
// managed-catalog loading). Kept in one place so the form and the extracted
// hooks in src/lib/hooks/ agree on shapes without a circular import.

/** A stored API-key handle as projected to the client (value is masked). */
export interface SecretState {
  id: string;
  value: string;
  label: string;
  active: boolean;
}

/** A model id (+ optional display name) offered in the BYOK model picker. */
export interface ModelInfo {
  id: string;
  name?: string;
}

/** A branded Char catalog model as served by GET /api/char-models (no backends/keys). */
export interface PublicCharModel {
  id: string;
  name: string;
  description: string;
  inputPerMillion: number;
  outputPerMillion: number;
  contextWindow?: number;
}

/** Connection-test / probe lifecycle. */
export type TestState =
  | { kind: "idle" }
  | { kind: "testing" }
  | { kind: "ok"; count: number; listed: boolean }
  | { kind: "error"; message: string; detail?: string };

/** OpenRouter OAuth (PKCE) lifecycle. */
export type OAuthState =
  | { kind: "idle" }
  | { kind: "redirecting" }
  | { kind: "exchanging" }
  | { kind: "ok" }
  | { kind: "error"; message: string };

/** The keyState map: provider secretKey → its stored handles (or null = none). */
export type KeyState = Record<string, SecretState[] | null>;

/**
 * A page-load result that keeps "loaded (maybe empty)" distinct from "failed to
 * load." Fragility audit #26: `.catch(() => [])` conflated a Postgres outage with
 * an empty catalog / a $0 wallet, so a blip looked like the user's money vanished.
 */
export type Loaded<T> = { ok: true; value: T } | { ok: false };

/**
 * Server-prefetched Char panel (FE-12): the branded catalog + the viewer's
 * spendable balance, each loaded independently so one source failing never blanks
 * the other or the rest of the page.
 */
export interface InitialCharPanel {
  models: Loaded<PublicCharModel[]>;
  /** USD; `value` is null only when a balance is genuinely absent — never on error. */
  balanceUsd: Loaded<number | null>;
}

/** The resolved Char-panel view the picker renders: success / empty / error, per
 *  section, independently. */
export interface CharPanelView {
  charModels: PublicCharModel[];
  balanceUsd: number | null;
  loadingChar: boolean;
  /** The catalog could not be loaded (seed failed AND no live data) — show an
   *  honest retry affordance, NOT the "no models configured" empty state. */
  catalogError: boolean;
  /** The balance could not be loaded — show retry, NOT "$0". */
  balanceError: boolean;
}

/**
 * Fold the SSR seed together with the live SWR result into the render decision.
 * Pure (no React/SWR/DOM) so the failure path — the whole point of audit #26 —
 * is unit-testable without a browser or a live DB outage.
 *
 * The invariant: an error is reported ONLY when there is genuinely nothing to
 * show (no seeded data and no fetched data). If a seed succeeded we keep showing
 * it even if a later background revalidation errors (stale-but-honest), and a
 * successful-but-empty load stays "empty", never "error".
 */
export function resolveCharPanel(
  seed: InitialCharPanel | undefined,
  live: {
    /** SWR data — undefined until it resolves; pre-seeded on server success. */
    models: PublicCharModel[] | undefined;
    balanceUsd: number | null | undefined;
    /** SWR reported a fetch error for this source. */
    modelsFetchError: boolean;
    balanceFetchError: boolean;
    /** SWR is on its first load with no data yet. */
    modelsLoading: boolean;
    balanceLoading: boolean;
  },
): CharPanelView {
  const seedModelsFailed = seed?.models.ok === false;
  const seedBalanceFailed = seed?.balanceUsd.ok === false;

  const haveModels = live.models !== undefined;
  const haveBalance = live.balanceUsd !== undefined;

  const catalogError = !haveModels && (live.modelsFetchError || seedModelsFailed);
  const balanceError = !haveBalance && (live.balanceFetchError || seedBalanceFailed);

  const charModels = live.models ?? (seed?.models.ok ? seed.models.value : []);
  const balanceUsd =
    live.balanceUsd !== undefined ? live.balanceUsd : seed?.balanceUsd.ok ? seed.balanceUsd.value : null;

  // Show "loading" only with nothing yet AND no error to report — never over an
  // error (that would hide the outage) and never over seeded/fetched data.
  const loadingChar = live.modelsLoading && !haveModels && !catalogError;

  return { charModels, balanceUsd, loadingChar, catalogError, balanceError };
}
