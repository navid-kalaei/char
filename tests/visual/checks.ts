// Machine checks on every capture (docs/testing/visual-regression.md §4.4.2).
// `capture()` attaches a collector before `goto` and runs the DOM checks just
// before the screenshot; the result is one row of .visual/crawl/report.json. A
// failing check never stops the crawl — it is data for the contact sheet
// (`npm run visual:report`), which badges and filters on `flags`.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

import { ANALYTICS_EVENTS_API } from "../../src/lib/api-urls.ts";
import { CRAWL_DIR } from "./paths.ts";

/** WCAG 2.5.8 (Target Size, Minimum): 24×24 CSS px. */
const MIN_TARGET_PX = 24;
/** How many offending elements a row names; the count is always full. */
const MAX_LISTED = 5;

/**
 * Failed requests that are expected, each with its reason. A request matching
 * one is dropped from check (c); everything else ≥400 or aborted is flagged.
 */
export const REQUEST_ALLOWLIST: { match: RegExp; reason: string }[] = [
  {
    match: new RegExp(`^[^?#]*${ANALYTICS_EVENTS_API}([?#]|$)`),
    reason:
      "the crawl's own stub: capture.ts answers the analytics beacon with a local 204, and a beacon still in flight when the test closes the page is aborted (net::ERR_ABORTED) — nothing reaches the server either way",
  },
];

export type CheckName = "overflow" | "console" | "requests" | "overlay" | "targets" | "navigation";

export interface CheckRow {
  state: string;
  name: string;
  viewport: string;
  /** CSS px; the contact sheet orders its columns by it. */
  viewportWidth: number;
  path: string;
  /** The PNG, relative to the crawl dir: `<state>/<name>--<viewport>.png`. */
  file: string;
  height: number;
  tiles: number;
  /** The checks that failed, in CheckName order. Empty = clean. */
  flags: CheckName[];
  /** (a) Horizontal overflow: null unless the document scrolls sideways
   *  (scrollWidth > clientWidth — the layout viewport, which a mobile zoom-out
   *  cannot widen the way it can innerWidth). */
  overflow: { scrollWidth: number; clientWidth: number; offenders: { selector: string; right: number }[] } | null;
  /** (b) console.error, uncaught page errors, React hydration warnings. */
  console: { errors: string[]; pageErrors: string[]; hydration: string[] };
  /** (c) Status ≥400 or failed/aborted, minus REQUEST_ALLOWLIST. */
  requests: { url: string; status: number | null; error: string | null }[];
  /** (d) The Next dev error overlay is up (its dialog, or the badge in error). */
  overlay: boolean;
  /** (e) Touch viewports only (null otherwise): visible targets < 24×24. */
  targets: { count: number; selectors: string[] } | null;
  /** (f) The navigation did not end where the row expects, or was not 2xx. */
  navigation: { status: number | null; finalPath: string; redirected: boolean } | null;
}

const clip = (s: string): string => (s.length > 300 ? `${s.slice(0, 300)}…` : s);

/** Attach before `goto`: collects console, page errors and failed requests. */
export function collectEvents(page: Page): Pick<CheckRow, "console" | "requests"> {
  const out: Pick<CheckRow, "console" | "requests"> = {
    console: { errors: [], pageErrors: [], hydration: [] },
    requests: [],
  };
  const allowed = (url: string): boolean => REQUEST_ALLOWLIST.some((a) => a.match.test(url));
  page.on("console", (msg) => {
    const type = msg.type();
    if (type !== "error" && type !== "warning") return;
    const text = clip(msg.text());
    // The browser's own line for a failed request: check (c) owns those, and
    // an allowlisted one must not come back in through (b).
    if (text.startsWith("Failed to load resource:")) return;
    if (/hydrat/i.test(text)) out.console.hydration.push(text);
    else if (type === "error") out.console.errors.push(text);
  });
  page.on("pageerror", (err) => {
    const text = clip(`${err.name}: ${err.message}`);
    (/hydrat/i.test(text) ? out.console.hydration : out.console.pageErrors).push(text);
  });
  page.on("response", (res) => {
    if (res.status() >= 400 && !allowed(res.url())) out.requests.push({ url: res.url(), status: res.status(), error: null });
  });
  page.on("requestfailed", (req) => {
    if (!allowed(req.url())) out.requests.push({ url: req.url(), status: null, error: req.failure()?.errorText ?? "failed" });
  });
  return out;
}

/** Checks (a), (d), (e), run in the page just before the screenshot. */
export async function domChecks(
  page: Page,
  touch: boolean,
): Promise<Pick<CheckRow, "overflow" | "overlay" | "targets">> {
  return page.evaluate(
    ({ touch, minPx, maxListed }) => {
      const selectorOf = (el: Element): string => {
        const parts: string[] = [];
        for (let e: Element | null = el; e && e !== document.body && parts.length < 3; e = e.parentElement) {
          let s = e.tagName.toLowerCase();
          // A generated id (React useId, Base UI) changes between renders: not a selector.
          if (e.id && !/^radix-|^base-ui-|_R_|^:|«/.test(e.id)) {
            parts.unshift(`${s}#${e.id}`);
            break;
          }
          const attr = e.getAttribute("data-attr") ?? e.getAttribute("data-testid");
          if (attr) s += `[data-attr="${attr}"]`;
          else if (typeof e.className === "string" && e.className.trim()) {
            s += `.${e.className.trim().split(/\s+/).slice(0, 2).join(".")}`;
          }
          parts.unshift(s);
        }
        return parts.join(" > ");
      };
      const visible = (el: Element, r: DOMRect): boolean => {
        // ≤1 px is the sr-only pattern: not a visual target.
        if (r.width <= 1 || r.height <= 1) return false;
        const cs = getComputedStyle(el);
        return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0;
      };
      /** Clipped by an ancestor (a scroll track, overflow-hidden), so it cannot widen the page. */
      const clipped = (el: Element): boolean => {
        for (let e = el.parentElement; e && e !== document.documentElement; e = e.parentElement) {
          const cs = getComputedStyle(e);
          if (cs.overflowX !== "visible" || cs.position === "fixed") return true;
        }
        return false;
      };

      // (a) Horizontal overflow. The offenders are the OUTERMOST elements past
      // the right edge (their children extend too, and add nothing).
      const vw = document.documentElement.clientWidth;
      const scrollWidth = document.documentElement.scrollWidth;
      let overflow = null;
      if (scrollWidth > vw) {
        const past = (el: Element): boolean => el.getBoundingClientRect().right > vw + 1;
        const offenders: { selector: string; right: number }[] = [];
        for (const el of document.body.querySelectorAll("*")) {
          if (offenders.length >= maxListed) break;
          const r = el.getBoundingClientRect();
          if (!past(el) || !visible(el, r) || getComputedStyle(el).position === "fixed" || clipped(el)) continue;
          if (el.parentElement && el.parentElement !== document.body && past(el.parentElement)) continue;
          const selector = selectorOf(el);
          // Siblings in one overflowing row share a selector: name it once.
          if (!offenders.some((o) => o.selector === selector)) offenders.push({ selector, right: Math.round(r.right) });
        }
        overflow = { scrollWidth, clientWidth: vw, offenders };
      }

      // (d) The Next dev overlay lives in <nextjs-portal>'s shadow root. The
      // toast and issues pill are always mounted (hidden: devIndicators is off
      // on the visual server), so the signal is the error dialog itself or the
      // badge in its error state (Next 16.2, probed in session 5b).
      const overlay = Boolean(
        document
          .querySelector("nextjs-portal")
          ?.shadowRoot?.querySelector('[data-nextjs-dialog], [data-next-badge][data-error="true"]'),
      );

      // (e) Touch targets < 24×24. Exempt, per WCAG 2.5.8: inline links in
      // text, and an undersized target whose 24×24 box (centred on it) touches
      // no other target.
      // ponytail: a square stands in for the spec's 24 px circle — slightly
      // stricter at the corners; switch to the circle if it ever flags a pass.
      /** Scrolled out of view: the target's centre lies outside an ancestor's
       *  clip box (a transcript row above the scroller's top edge, an item
       *  scrolled off a track). Not on screen, so not a target (H-22: a sender
       *  name hidden under the chat header was flagged against the header's
       *  controls, and moved with the scroll position). */
      const scrolledOut = (el: Element, r: DOMRect): boolean => {
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        for (let e = el.parentElement; e && e !== document.documentElement; e = e.parentElement) {
          const cs = getComputedStyle(e);
          if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
          const b = e.getBoundingClientRect();
          if (cx < b.left || cx > b.right || cy < b.top || cy > b.bottom) return true;
        }
        return false;
      };
      let targets = null;
      if (touch) {
        // While a modal is open, only its own controls can be tapped: what is
        // behind its backdrop is not a target. Last in DOM order = the most
        // recently portalled = the top one. (A message's action sheet once
        // flagged the transcript's buttons underneath it.)
        const modal = [...document.querySelectorAll('[aria-modal="true"]')].at(-1) ?? null;
        const all = [
          ...document.querySelectorAll(
            'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="switch"], [role="menuitem"], [tabindex]:not([tabindex="-1"])',
          ),
        ]
          // A checkbox/radio wrapped in its <label> is hit through the label
          // (a tap anywhere on it toggles the input), so the label IS the
          // target, per WCAG 2.5.8. Measured bare, every 16px box in a 44px
          // `min-h-11` row was flagged once the touch checks ran under touch.
          .map((el) => {
            const label = el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio") ? el.closest("label") : null;
            const hit = label ?? el;
            return { el: hit, r: hit.getBoundingClientRect() };
          })
          .filter(({ el, r }) => visible(el, r) && !scrolledOut(el, r) && !(modal && !modal.contains(el)));
        const small = all.filter(
          ({ el, r }) =>
            (r.width < minPx || r.height < minPx) && !(el.tagName === "A" && getComputedStyle(el).display === "inline"),
        );
        const failing = small.filter(({ el, r }) => {
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          const h = minPx / 2;
          return all.some(
            (o) =>
              o.el !== el &&
              !o.el.contains(el) &&
              !el.contains(o.el) &&
              o.r.left < cx + h &&
              o.r.right > cx - h &&
              o.r.top < cy + h &&
              o.r.bottom > cy - h,
          );
        });
        targets = { count: failing.length, selectors: failing.slice(0, maxListed).map(({ el }) => selectorOf(el)) };
      }
      return { overflow, overlay, targets };
    },
    { touch, minPx: MIN_TARGET_PX, maxListed: MAX_LISTED },
  );
}

export function flagsOf(row: Omit<CheckRow, "flags">): CheckName[] {
  const flags: CheckName[] = [];
  if (row.overflow) flags.push("overflow");
  const c = row.console;
  if (c.errors.length + c.pageErrors.length + c.hydration.length > 0) flags.push("console");
  if (row.requests.length) flags.push("requests");
  if (row.overlay) flags.push("overlay");
  if (row.targets && row.targets.count > 0) flags.push("targets");
  if (row.navigation) flags.push("navigation");
  return flags;
}

/** An `/api/auth/get-session` call aborted by a navigation or the page
 *  closing: one or two per capture, on a handful of pages, in some runs and
 *  not others (open item 21's storm is the same request in the hundreds). */
const abortedGetSession = (r: CheckRow["requests"][number]): boolean =>
  r.error === "net::ERR_ABORTED" && /\/api\/auth\/get-session([?#]|$)/.test(r.url);

/** The flags the GATE asserts (§6.1) and known-flags.json stores: flagsOf()
 *  minus a `requests` flag whose only entries are aborted get-session calls.
 *  The report row keeps them (the contact sheet still shows a storm); the
 *  gate does not, because the first compare run failed a pixel-identical
 *  capture on a flag that had flapped between the baseline run and it. */
export function gateFlagsOf(row: Omit<CheckRow, "flags">): CheckName[] {
  return flagsOf({ ...row, requests: row.requests.filter((r) => !abortedGetSession(r)) });
}

/** Appended per capture (O_APPEND — safe across workers); the teardown
 *  compiles it into report.json. One pair per section dir (crawl, flows). */
const reportLog = (dir: string): string => path.join(dir, "report.jsonl");

export function appendRow(row: CheckRow, dir: string = CRAWL_DIR): void {
  mkdirSync(dir, { recursive: true });
  appendFileSync(reportLog(dir), `${JSON.stringify(row)}\n`);
}

/** report.jsonl → report.json: one row per capture, the latest wins (a
 *  filtered re-run appends over an earlier full run's rows). Crawl order is
 *  kept — states and pages appear as crawl.urls.ts lists them, which is the
 *  order the contact sheet shows them in. */
export function compileReport(dir: string = CRAWL_DIR): number {
  const log = reportLog(dir);
  if (!existsSync(log)) return 0;
  const rows = new Map<string, unknown>();
  for (const line of readFileSync(log, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const row: unknown = JSON.parse(line);
    if (row && typeof row === "object" && "file" in row && typeof row.file === "string") rows.set(row.file, row);
  }
  writeFileSync(path.join(dir, "report.json"), `${JSON.stringify([...rows.values()], null, 1)}\n`);
  return rows.size;
}
