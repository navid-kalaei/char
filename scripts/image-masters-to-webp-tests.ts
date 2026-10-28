// Self-check for scripts/image-masters-to-webp.ts against a throwaway dir:
// a PNG image master and a PNG avatar master are replaced IN PLACE by WebP of
// the same dimensions under the SAME key; an already-WebP master is skipped;
// junk is listed and never touched; a second --write converts 0; --verify's
// disk half names exactly the junk. No DB, no real blob dir.
//
//   npm run test:image-masters-webp
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "../src/lib/images/sharp.ts";
import { imageMimeOf } from "../src/lib/images/mime.ts";
import { convertDir, MASTER_KEY_RE, verifyDir } from "./image-masters-to-webp.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const hex = (seed: string) => seed.repeat(64).slice(0, 64);
const solid = (w: number, h: number, bg: string) => sharp({ create: { width: w, height: h, channels: 3, background: bg } });

async function main(): Promise<number> {
  const dir = await mkdtemp(path.join(tmpdir(), "masters-webp-"));
  try {
    const IMG = hex("a");
    const AVA = `${hex("b")}.avatar`;
    const WEBP = hex("c");
    const JUNK = `${hex("d")}.avatar`;
    const TILE = `${hex("a")}.tile`; // a derivative: never a master, never touched
    await writeFile(path.join(dir, IMG), await solid(20, 30, "#102030").png().toBuffer());
    await writeFile(path.join(dir, AVA), await solid(16, 24, "#304050").png().toBuffer());
    await writeFile(path.join(dir, WEBP), await solid(8, 8, "#506070").webp().toBuffer());
    await writeFile(path.join(dir, JUNK), Buffer.from("fake-fixture-bytes"));
    await writeFile(path.join(dir, TILE), await solid(4, 4, "#000").png().toBuffer());
    const pngSize = (await stat(path.join(dir, IMG))).size;

    check("MASTER_KEY_RE accepts a bare hash and <hash>.avatar, rejects derivatives", [IMG, AVA].every((k) => MASTER_KEY_RE.test(k)) && !MASTER_KEY_RE.test(TILE) && !MASTER_KEY_RE.test(`${IMG}.avatar160`));

    console.log("\n--dry-run\n");
    const dry = await convertDir(dir, { write: false, only: null }, () => {});
    check("dry run counts 2 to convert, 1 skipped, 1 undecodable, 0 failed", dry.converted === 2 && dry.skipped === 1 && dry.undecodable.length === 1 && dry.encodeFailed.length === 0, JSON.stringify(dry));
    check("dry run touched nothing (image master is still the PNG)", imageMimeOf(await readFile(path.join(dir, IMG))) === "image/png");

    console.log("\n--write\n");
    const w = await convertDir(dir, { write: true, only: null }, () => {});
    check("write converts 2, skips 1, lists the junk, fails 0", w.converted === 2 && w.skipped === 1 && w.undecodable[0] === JUNK && w.encodeFailed.length === 0, JSON.stringify(w));
    const img = await readFile(path.join(dir, IMG));
    const ava = await readFile(path.join(dir, AVA));
    check("image master is now WebP under the SAME key", imageMimeOf(img) === "image/webp");
    check("avatar master is now WebP under the SAME key", imageMimeOf(ava) === "image/webp");
    const m = await sharp(img).metadata();
    const a = await sharp(ava).metadata();
    check("dimensions preserved (20×30, 16×24)", m.width === 20 && m.height === 30 && a.width === 16 && a.height === 24);
    check("bytesBefore/bytesAfter reflect the replacement", w.bytesBefore >= pngSize && w.bytesAfter > 0 && w.bytesAfter < w.bytesBefore + pngSize, `${w.bytesBefore} → ${w.bytesAfter}`);
    check("junk is byte-identical (never touched)", (await readFile(path.join(dir, JUNK))).toString() === "fake-fixture-bytes");
    check("the derivative is untouched (still PNG — not a master)", imageMimeOf(await readFile(path.join(dir, TILE))) === "image/png");
    check("no temp file left behind", !(await readdir(dir)).some((x) => x.endsWith(".tmp")));

    console.log("\n--write again (idempotent)\n");
    const again = await convertDir(dir, { write: true, only: null }, () => {});
    check("second write converts 0 and skips 3", again.converted === 0 && again.skipped === 3, JSON.stringify(again));

    console.log("\n--only avatars\n");
    await writeFile(path.join(dir, hex("e")), await solid(5, 5, "#fff").png().toBuffer());
    const onlyAv = await convertDir(dir, { write: true, only: "avatars" }, () => {});
    check("--only avatars leaves a PNG image master alone", onlyAv.converted === 0 && imageMimeOf(await readFile(path.join(dir, hex("e")))) === "image/png", JSON.stringify(onlyAv));

    console.log("\n--verify (disk half)\n");
    const v = await verifyDir(dir);
    check("verifyDir names exactly the junk and the untouched PNG as not-WebP", v.masters === 5 && v.notWebp.sort().join() === [JUNK, hex("e")].sort().join(), JSON.stringify(v));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  console.log(`\n${fail === 0 ? "\x1b[32m" : "\x1b[31m"}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  return fail === 0 ? 0 : 1;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error("[test:image-masters-webp] failed:", err);
    process.exitCode = 1;
  });
