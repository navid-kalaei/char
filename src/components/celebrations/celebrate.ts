import type { CreateTypes, Options } from "canvas-confetti";
import { assertNever } from "@/lib/utils";

/**
 * THE one door to `canvas-confetti` (fragility rule 3; docs/features/celebrations.md).
 * Every celebration on Char is `celebrate(<preset>)` — no other file imports the
 * library (celebrate.test.ts fails if one does), so the look, the particle
 * budget and the reduced-motion posture live in this table and nowhere else.
 *
 * The library is dynamic-imported on first use, so it never lands in the main
 * bundle; it draws on ONE fixed canvas this module appends to <body>.
 */

export type CelebrationName = "welcome" | "achievement" | "streak";

/**
 * Particle counts scale by VIEWPORT TIER (the demo's visual density, not its
 * raw count), never by capability sniffing — no UA, no touch. The desktop
 * numbers are the reference demo's; below Tailwind's `sm` (640px) the welcome
 * fires two thirds of them, because on a 360px viewport the full storm lay
 * over the card's own text for the first two seconds (decision 2, 2026-10-15).
 */
export const WELCOME_PER_CANNON = 90;
export const WELCOME_STREAM_MS = 900;
export const WELCOME_PER_CANNON_PHONE = 60;
export const WELCOME_STREAM_MS_PHONE = 600;
export const WELCOME_STREAM_PER_FRAME = 4;
/** Tailwind's default `sm` breakpoint (640px, untouched in globals.css @theme): below it is the phone tier. */
export const PHONE_TIER_QUERY = "(max-width: 639px)";
export const ACHIEVEMENT_COUNT = 55;
export const STREAK_COUNT = 45;

/** How long each celebration's toast stays up (tap dismisses it earlier). The
 *  welcome carries two links, so it lives longer and pauses under hover/focus
 *  (12 s → 9 s with its body line, decision 1, 2026-10-15). */
export const WELCOME_TOAST_MS = 9_000;
export const ACHIEVEMENT_TOAST_MS = 3200;

/** Theme tokens the paper is cut from (HSL triples in globals.css), plus white. */
const COLOR_TOKENS = ["--primary", "--favorite", "--remix", "--success", "--warning"] as const;

let firePromise: Promise<CreateTypes> | null = null;
let fire: CreateTypes | null = null;
let streamFrame = 0;

function loadFire(): Promise<CreateTypes> {
  firePromise ??= import("canvas-confetti").then(({ default: confetti }) => {
    const canvas = document.createElement("canvas");
    // z-consent, not z-dialog: the paper must paint over every dialog, including
    // one opened over a route overlay. pointer-events-none keeps taps reaching the page.
    canvas.className = "pointer-events-none fixed inset-0 z-consent size-full";
    canvas.setAttribute("aria-hidden", "true");
    canvas.dataset.celebrations = "";
    document.body.appendChild(canvas);
    fire = confetti.create(canvas, { resize: true, useWorker: true, disableForReducedMotion: true });
    return fire;
  });
  return firePromise;
}

/** The theme tokens resolved to hex — canvas-confetti only parses `#rrggbb`. */
function themeColors(): string[] {
  const css = getComputedStyle(document.documentElement);
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return ["#ffffff"];
  const colors = COLOR_TOKENS.map((token) => {
    ctx.fillStyle = "#ffffff"; // an unset/invalid token falls back to white
    ctx.fillStyle = `hsl(${css.getPropertyValue(token).trim()})`;
    return String(ctx.fillStyle);
  });
  return [...colors, "#ffffff"];
}

function runPreset(shoot: CreateTypes, name: CelebrationName): void {
  const base: Options = { colors: themeColors(), disableForReducedMotion: true };
  switch (name) {
    case "welcome": {
      // Two angled cannons from the bottom corners, then a short stream rising
      // from random points along the bottom edge.
      const phone = window.matchMedia(PHONE_TIER_QUERY).matches;
      const cannon: Options = { ...base, particleCount: phone ? WELCOME_PER_CANNON_PHONE : WELCOME_PER_CANNON, spread: 70, startVelocity: 55, gravity: 0.9, ticks: 260, scalar: 1.1 };
      void shoot({ ...cannon, angle: 60, origin: { x: 0, y: 0.95 } });
      void shoot({ ...cannon, angle: 120, origin: { x: 1, y: 0.95 } });
      const end = Date.now() + (phone ? WELCOME_STREAM_MS_PHONE : WELCOME_STREAM_MS);
      const frame = () => {
        void shoot({ ...base, particleCount: WELCOME_STREAM_PER_FRAME, angle: 90, spread: 100, startVelocity: 40, gravity: 0.9, ticks: 260, origin: { x: Math.random(), y: 1 } });
        streamFrame = Date.now() < end ? requestAnimationFrame(frame) : 0;
      };
      frame();
      return;
    }
    case "achievement":
      void shoot({ ...base, particleCount: ACHIEVEMENT_COUNT, spread: 80, startVelocity: 35, ticks: 180, origin: { x: 0.5, y: 0.92 } });
      return;
    case "streak":
      void shoot({ ...base, particleCount: STREAK_COUNT, angle: 90, spread: 40, startVelocity: 45, ticks: 200, origin: { x: 0.5, y: 0.6 }, shapes: ["star", "circle"] });
      return;
    default:
      return assertNever(name);
  }
}

/** Don't even download the library for a viewer who asked for less motion. */
function paperAllowed(): boolean {
  return typeof window !== "undefined" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Start the library download ahead of a celebration that is known to be
 * coming (the welcome waits on its credit read before the card shows), so the
 * paper falls WITH the card instead of a chunk load later — 1.3–2.6 s later on
 * a cold dev server (Session 8). Idempotent; a failure just means no paper.
 */
export function preloadCelebrations(): void {
  if (!paperAllowed()) return;
  loadFire().catch(() => {
    firePromise = null;
  });
}

/** Throw a preset. Fire-and-forget: a failed chunk load just means no paper. */
export function celebrate(name: CelebrationName): void {
  if (!paperAllowed()) return;
  // Always async, even once loaded: a dev StrictMode unmount/remount runs
  // resetCelebrations() between the trigger and the shot without cancelling it.
  loadFire().then(
    (shoot) => runPreset(shoot, name),
    () => {
      firePromise = null; // let the next call retry the import
    },
  );
}

/** Stop the stream and clear the canvas — called on unmount of <Moments/>. */
export function resetCelebrations(): void {
  if (streamFrame) cancelAnimationFrame(streamFrame);
  streamFrame = 0;
  fire?.reset();
}
