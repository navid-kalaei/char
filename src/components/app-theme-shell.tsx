"use client";

import { useEffect, type ReactNode } from "react";
import { useLocalStorage } from "usehooks-ts";

import { GENDER_THEMING_ENABLED } from "@/lib/auth/demographics";

/**
 * Carries the accent-theme scope for the authenticated app, and — for admins
 * only — exposes a live theme switcher.
 *
 * The server renders this with `genderThemeClass(...)`, which is currently
 * PARKED (`GENDER_THEMING_ENABLED`, lib/auth/demographics.ts) and returns "" for
 * everyone: every user gets the house blue, and the `.theme-*` blocks in
 * globals.css are dormant — kept so reactivation is a flag flip, not a rewrite.
 *
 * The admin swatch picker rides the SAME flag and is therefore hidden today:
 * with nobody themable there is nothing to preview, and it was only occupying
 * the bottom-left corner. When enabled, an admin can temporarily override the
 * accent for THEIR browser session to preview each theme on the real app; the
 * override lives in localStorage so it survives navigation, never touches the
 * stored gender, and is invisible to non-admins. The override machinery below
 * stays wired (a stale stored key is simply never applied while hidden), so
 * bringing it back is the same one-line flip.
 *
 * display:contents keeps the variable scope without a layout box, so the dvh/flex
 * chat layouts inherited from <body> are untouched.
 *
 * The active theme class is ALSO mirrored onto <html> (see the effect below).
 * Modals/dialogs render through createPortal to document.body, OUTSIDE this
 * wrapper — so without the <html> mirror they'd fall back to the default accent.
 * Putting the class on <html> means every route AND every portal inherits the
 * same theme vars. The wrapper stays for server-rendered, flash-free theming of
 * the main subtree; the <html> mirror covers everything that escapes to <body>.
 */

const STORAGE_KEY = "char.admin.themeOverride";

// The parenthetical is the gender this accent maps to IF gender theming is ever
// un-parked (genderThemeClass) — today it drives nothing but this preview.
const THEME_OPTIONS = [
  { key: "default", label: "Blue (default)", cls: "", swatch: "217 91% 60%" },
  { key: "rose", label: "Rose (female)", cls: "theme-rose", swatch: "344 85% 59%" },
  { key: "amethyst", label: "Amethyst (non-binary)", cls: "theme-amethyst", swatch: "265 80% 63%" },
  { key: "teal", label: "Teal (other)", cls: "theme-teal", swatch: "176 82% 41%" },
] as const;

// Every override theme class — used to clear stale ones off <html> before
// applying the active one, so switching themes never leaves two classes stacked.
const ALL_THEME_CLASSES = THEME_OPTIONS.map((t) => t.cls).filter(Boolean);

export function AppThemeShell({
  initialThemeClass,
  isAdmin,
  children,
}: {
  initialThemeClass: string;
  isAdmin: boolean;
  children: ReactNode;
}) {
  // "" = no override (use the server class — the house default while gender
  // theming is parked). A string key = admin override, persisted in
  // localStorage so it survives navigation. Backed by
  // usehooks-ts useLocalStorage with `initializeWithValue: false`, so server +
  // first client render see "" (no hydration mismatch), then the stored value is
  // read after hydration. Identity (de)serializers keep the raw key string.
  // Non-admins ignore any stored value entirely.
  const [stored, setStored, removeStored] = useLocalStorage(STORAGE_KEY, "", {
    serializer: (v) => v,
    deserializer: (v) => v,
    initializeWithValue: false,
  });
  const overrideKey = GENDER_THEMING_ENABLED && isAdmin && stored ? stored : null;

  const overrideCls =
    overrideKey != null
      ? (THEME_OPTIONS.find((t) => t.key === overrideKey)?.cls ?? null)
      : null;
  const themeClass = overrideCls ?? initialThemeClass;

  // Mirror the active theme onto <html> so portaled content (dialogs, the peek
  // popup, the lightbox — all createPortal'd to <body>) inherits the same accent
  // vars as the in-tree UI. Clear any prior theme class first so toggling never
  // stacks two.
  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove(...ALL_THEME_CLASSES);
    if (themeClass) root.classList.add(themeClass);
    // Unmounting means we've left the themed subtree — e.g. soft-navigating from
    // an (app) page to Discover, which lives in (public) and renders no shell.
    // Without this the class outlives the component, so the destination renders
    // themed while a hard load of the SAME url renders default: one page, two
    // appearances depending on how you got there.
    return () => {
      root.classList.remove(...ALL_THEME_CLASSES);
    };
  }, [themeClass]);

  function choose(key: string) {
    setStored(key);
  }
  function reset() {
    removeStored();
  }

  return (
    <>
      {/* The FIRST box of every page that mounts the shell in its page segment
          (all of (public), via PublicShell). Next's scroll-to-top on a soft
          navigation starts from the new segment's first DOM node and skips any
          node whose rect is all zeros — which the display:contents wrapper
          below always is — then gives up when no sibling follows, so a public
          page opened at the previous page's scrollY. A zero-height full-width
          block is a real rect that lays out as nothing in the flex column. */}
      <div aria-hidden data-scroll-anchor />
      <div className={themeClass} style={{ display: "contents" }}>
        {children}
        {GENDER_THEMING_ENABLED && isAdmin && (
          <AdminThemeSwitcher activeKey={overrideKey} onChoose={choose} onReset={reset} />
        )}
      </div>
    </>
  );
}

function AdminThemeSwitcher({
  activeKey,
  onChoose,
  onReset,
}: {
  activeKey: string | null;
  onChoose: (key: string) => void;
  onReset: () => void;
}) {
  return (
    <div className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-full border border-border bg-card/95 px-3 py-2 shadow-lg backdrop-blur-sm">
      <span className="text-xs font-medium text-muted-foreground">Theme</span>
      {THEME_OPTIONS.map((t) => (
        <button
          key={t.key}
          type="button"
          onClick={() => onChoose(t.key)}
          title={t.label}
          aria-label={`Preview ${t.label}`}
          aria-pressed={activeKey === t.key}
          className={`h-5 w-5 rounded-full ring-offset-2 ring-offset-card transition ${
            activeKey === t.key ? "ring-2 ring-foreground" : "ring-0"
          }`}
          // Swatches show the true hue regardless of the active theme, so they're
          // inline values rather than var(--primary).
          style={{ backgroundColor: `hsl(${t.swatch})` }}
        />
      ))}
      <button
        type="button"
        onClick={onReset}
        className="ml-1 text-xs text-muted-foreground transition hover:text-foreground"
        title="Clear override — back to the default theme"
      >
        Reset
      </button>
    </div>
  );
}
