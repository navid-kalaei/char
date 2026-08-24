import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// ── Drift guard: the shell has ONE definition (app-shell doc) ────────────────
//
// AppNav + AppThemeShell are the app chrome. History shows what happens when a
// layout hand-inlines them instead of mounting a shell component: the copies
// drift (studio's rail copy lost the invite modal's home; PublicShell's copy
// lost `Promise.all` AND `DiscordInviteModal` before the 2026-08-24
// consolidation). This guard makes the rule structural: chrome is mounted ONLY
// through `AppShell`/`RailShell` (app-shell.tsx) — everything else imports the
// shells, never the parts.
//
// Source-text guard, not a runtime one, for the same reason as
// tab-bar-clearance.test.ts: the offense is an import line, and imports are
// visible in source with zero setup.

const SRC = join(__dirname, "..");

/** Every .ts/.tsx file under src/, relative to src/. */
function walk(dir: string, out: string[] = [], base = dir): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out, base);
    else if (/\.tsx?$/.test(name)) out.push(full.slice(base.length + 1));
  }
  return out;
}

/** Files allowed to import the chrome PARTS. */
const PART_IMPORTERS: Record<string, string[]> = {
  // Both parts: only the one shell definition. A chrome-less surface that
  // genuinely needs the theme alone would extend this list deliberately.
  '@/components/app-nav"': ["components/app-shell.tsx"],
  '@/components/app-theme-shell"': ["components/app-shell.tsx"],
};

describe("app chrome has one definition", () => {
  const files = walk(SRC);

  for (const [importPath, allowed] of Object.entries(PART_IMPORTERS)) {
    it(`only the shell imports ${importPath.replace('"', "")}`, () => {
      const offenders = files.filter((file) => {
        if (allowed.includes(file)) return false;
        if (file.endsWith(".test.ts") || file.endsWith(".test.tsx")) return false;
        const source = readFileSync(join(SRC, file), "utf8");
        return source.includes(`from "${importPath.slice(0, -1)}"`);
      });
      expect(
        offenders,
        `these files import the chrome part directly — mount <AppShell>/<RailShell> ` +
          `(components/app-shell.tsx) instead, or extend the allowlist deliberately`
      ).toEqual([]);
    });
  }

  it("the shell definition itself still mounts both parts (non-vacuity)", () => {
    const shell = readFileSync(join(SRC, "components/app-shell.tsx"), "utf8");
    expect(shell).toContain('from "@/components/app-nav"');
    expect(shell).toContain('from "@/components/app-theme-shell"');
  });
});
