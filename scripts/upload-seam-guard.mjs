// Static guard: every image a user uploads crosses the CSAM screen (L19).
//
//   npm run test:upload-seam   (in test:guards)
//
// The screen (src/lib/images/csam-screen.ts) has exactly TWO doors —
// `readValidatedImage` (lib/image-validation.ts) and the card-import path
// (lib/characters/import.ts, whose PNG the sanitizer re-encodes itself). A
// route that reads a File from `formData()` and stores it through anything
// else is the bug class this prevents: the screen is in one function so no
// per-route wiring exists to forget, but a NEW route can still bypass that
// function. So: every route.ts that calls formData() must reference one of
// the two doors, and both doors must still call the screen.

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const APP_DIR = "src/app";
const SCREEN_CALL = "screenUploadForCsam(";
const DOORS = [
  ["readValidatedImage(", "src/lib/image-validation.ts"],
  ["importCardFile(", "src/lib/characters/import.ts"],
];

// Routes that read formData() but take NO image: list them with the reason.
const NON_IMAGE_FORM_ROUTES = new Map([
  // (none today — every multipart route on the platform carries an image)
]);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name === "route.ts") out.push(p);
  }
  return out;
}

let fail = 0;
const ok = (m) => console.log(`  \x1b[32m✓\x1b[0m ${m}`);
const bad = (m) => { fail++; console.log(`  \x1b[31m✗ ${m}\x1b[0m`); };

console.log("upload-seam guard");

// 1. Both doors still call the screen.
for (const [, file] of DOORS) {
  const src = readFileSync(file, "utf8");
  if (src.includes(SCREEN_CALL)) ok(`${file} calls ${SCREEN_CALL}…)`);
  else bad(`${file} no longer calls ${SCREEN_CALL}…) — an upload door without the CSAM screen`);
}

// 2. Every formData() route goes through a door.
let formRoutes = 0;
for (const file of walk(APP_DIR)) {
  const src = readFileSync(file, "utf8");
  if (!src.includes("formData()")) continue;
  formRoutes++;
  const rel = path.relative(APP_DIR, file);
  if (NON_IMAGE_FORM_ROUTES.has(rel)) {
    ok(`${rel} — multipart without an image (${NON_IMAGE_FORM_ROUTES.get(rel)})`);
    continue;
  }
  const door = DOORS.find(([call]) => src.includes(call));
  if (door) ok(`${rel} → ${door[0]}…)`);
  else
    bad(
      `${rel} reads formData() but stores through neither readValidatedImage() nor importCardFile() — ` +
        `route the upload through one of them (or list it in NON_IMAGE_FORM_ROUTES with a reason)`,
    );
}
if (formRoutes === 0) bad("found no formData() routes at all — the walker is broken, not the app");

if (fail > 0) {
  console.log(`\n${fail} upload-seam violation(s)`);
  process.exit(1);
}
console.log(`\n${formRoutes} multipart route(s) checked, every upload crosses the CSAM screen`);
