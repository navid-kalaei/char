// Drift guard for the page shell (mobile finding M-7). The space above a page
// title and the title's size are declared once, in components/page.tsx. This
// fails when a page hand-rolls either again — which is exactly how 41 copies
// drifted to three different paddings with no phone step.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(process.cwd(), "src");
const OWNER = join("components", "page.tsx");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return /\.tsx$/.test(e.name) && !/\.test\.tsx$/.test(e.name) ? [path] : [];
  });
}

const files = sources(SRC).filter((f) => !f.endsWith(OWNER));
const offenders = (pattern: RegExp) =>
  files.filter((f) => pattern.test(readFileSync(f, "utf8"))).map((f) => f.slice(SRC.length + 1));

describe("page shell is single-sourced", () => {
  it("no page hand-rolls the container <main> — use <Page>", () => {
    expect(offenders(/<main\b[^>]*\bcontainer\b/)).toEqual([]);
  });

  it("no page hand-rolls the page title's classes — use <PageTitle>", () => {
    // A bare `text-3xl` (no breakpoint prefix) is the old desktop-only title.
    expect(offenders(/<h1\b[^>]*[\s"]text-3xl/)).toEqual([]);
  });
});
