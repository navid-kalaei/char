// Drift guard: a text field is never under 16px on a phone. iOS Safari zooms
// the whole page in when a field under 16px takes focus, and the phone stays
// zoomed after the keyboard closes. `ui/input`, `ui/textarea` and `ui/select`
// are `text-base sm:text-sm`, but a caller's own size (`text-[12px]`) replaced
// that and 20 fields zoomed again. Set a smaller size only from a breakpoint
// up (`sm:text-xs`), and a hand-rolled field states its phone size, because
// it would otherwise inherit its parent's.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = join(process.cwd(), "src");
const FIELDS = new Set(["input", "textarea", "select", "Input", "Textarea", "Select"]);
const NOT_TEXT = /^(checkbox|radio|file|range|hidden|color|submit|button|reset)$/;
// A size class that applies on a phone: no variant, or `max-sm:`.
const PHONE_SIZE = /^(?:max-sm:)?text-(xs|sm|base|lg|[2-9]?xl|\[([\d.]+)px\])(?:\/\S+)?$/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return /\.tsx$/.test(e.name) && !/\.test\.tsx$/.test(e.name) ? [path] : [];
  });
}

/** The verdict for one field's className text, or null when it is fine. */
export function phoneSizeProblem(raw: boolean, classText: string): string | null {
  const sizes = classText
    .split(/[\s"'`{}(),]+/)
    .flatMap((t) => {
      const m = PHONE_SIZE.exec(t);
      return m ? [{ token: t, step: m[1] ?? "", px: m[2] }] : [];
    });
  const small = sizes.find((s) => s.step === "xs" || s.step === "sm" || (s.px !== undefined && Number(s.px) < 16));
  if (small) return `${small.token} applies on phones`;
  if (raw && sizes.length === 0) return "a hand-rolled field with no phone size inherits its parent's";
  return null;
}

function offenders(): string[] {
  const out: string[] = [];
  for (const file of sources(SRC)) {
    const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node: ts.Node) => {
      if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && FIELDS.has(node.tagName.getText(sf))) {
        const attrs = new Map<string, ts.JsxAttribute>();
        for (const p of node.attributes.properties) {
          if (ts.isJsxAttribute(p)) attrs.set(p.name.getText(sf), p);
        }
        const type = attrs.get("type")?.initializer;
        const typeText = type && ts.isStringLiteral(type) ? type.text : "";
        const className = attrs.get("className")?.initializer;
        // A class from a named constant (e.g. MODAL_SEARCH) is checked where it is declared.
        const fromConstant =
          className && ts.isJsxExpression(className) && className.expression && ts.isIdentifier(className.expression);
        if (!NOT_TEXT.test(typeText) && !attrs.has("readOnly") && !fromConstant) {
          const raw = /^[a-z]/.test(node.tagName.getText(sf));
          const problem = phoneSizeProblem(raw, className?.getText(sf) ?? "");
          if (problem) {
            const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
            out.push(`${file.slice(SRC.length + 1)}:${line + 1} ${problem}`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return out;
}

describe("text fields are 16px on phones", () => {
  it("the rule reads class strings the way Tailwind applies them", () => {
    expect(phoneSizeProblem(false, '"h-9 w-20 text-[12px]"')).toMatch(/text-\[12px\]/);
    expect(phoneSizeProblem(false, '"h-9 w-20 sm:text-xs"')).toBeNull();
    expect(phoneSizeProblem(true, '"w-full text-base sm:text-sm"')).toBeNull();
    expect(phoneSizeProblem(true, '"w-full max-sm:text-base/6"')).toBeNull();
    expect(phoneSizeProblem(true, '{cn("w-full", busy && "text-sm")}')).toMatch(/text-sm/);
    expect(phoneSizeProblem(true, '"w-full bg-transparent"')).toMatch(/inherits/);
    expect(phoneSizeProblem(false, '"text-muted-foreground"')).toBeNull();
  });

  it("no field sets a size under 16px that applies on a phone", () => {
    expect(offenders()).toEqual([]);
  });

  it("the shared primitives and the modal search stay 16px on phones", () => {
    for (const f of ["ui/input.tsx", "ui/textarea.tsx", "ui/select.tsx"]) {
      expect(readFileSync(join(SRC, "components", f), "utf8")).toMatch(/\btext-base sm:text-sm\b/);
    }
    expect(readFileSync(join(SRC, "components", "ui", "modal.tsx"), "utf8")).toMatch(
      /MODAL_SEARCH =\s*"[^"]*\btext-base sm:text-sm\b/,
    );
  });
});
