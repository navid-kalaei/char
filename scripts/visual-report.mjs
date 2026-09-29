// The visual crawl's contact sheet (docs/testing/visual-regression.md §4.4.2, §7):
// one static HTML page for triage, no dependencies.
//
//   npm run visual:report          → .visual/report/index.html
//
// Rows are pages, columns are viewports, grouped by state. Each cell is a
// thumbnail (click → the full-size PNG) with its machine-check badges from
// report.json (tests/visual/checks.ts). Two filters:
//   - "flagged only": cells with at least one failing check;
//   - "changed": cells whose PNG sha256 differs from the previous crawl's
//     (.visual/crawl-prev) — the pre-baseline regression check the fix rounds
//     rely on. Meaningful only when both dirs are UNFILTERED runs (§4.4.1).
//
// A SECTION is a directory holding PNGs plus a report.json of CheckRows, and an
// optional "-prev" twin. The flow specs (prompt 8) add theirs by appending one
// entry to SECTIONS; rows group by `state` (a flow's name) and list by `name`
// (its step). A section with no report.json is skipped.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const VISUAL = path.resolve(import.meta.dirname, "..", ".visual");
const OUT_DIR = path.join(VISUAL, "report");

const SECTIONS = [
  { id: "crawl", title: "Crawl", dir: path.join(VISUAL, "crawl"), prev: path.join(VISUAL, "crawl-prev") },
  { id: "flows", title: "Flows", dir: path.join(VISUAL, "flows"), prev: path.join(VISUAL, "flows-prev") },
];

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const href = (abs) => path.relative(OUT_DIR, abs).split(path.sep).map(encodeURIComponent).join("/");
const sha = (file) => (existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex") : null);

/** One line per failing check, for the badge tooltip and the details block. */
function detail(row, flag) {
  switch (flag) {
    case "overflow":
      return `scrollWidth ${row.overflow.scrollWidth} > ${row.overflow.clientWidth}: ${row.overflow.offenders.map((o) => `${o.selector} (right ${o.right})`).join("; ")}`;
    case "console":
      return [
        ...row.console.hydration.map((t) => `hydration: ${t}`),
        ...row.console.pageErrors.map((t) => `pageerror: ${t}`),
        ...row.console.errors.map((t) => `error: ${t}`),
      ].join("\n");
    case "requests":
      return row.requests.map((r) => `${r.status ?? r.error} ${r.url}`).join("\n");
    case "overlay":
      return "Next dev error overlay is up";
    case "targets":
      return `${row.targets.count} target(s) < 24×24: ${row.targets.selectors.join("; ")}`;
    case "navigation":
      return `HTTP ${row.navigation.status}, ended at ${row.navigation.finalPath}${row.navigation.redirected ? " (redirected)" : ""}`;
    default:
      return flag;
  }
}

/** Build a section's grid model: groups (states) → rows (pages) → cells (viewports). */
function loadSection(section) {
  const reportFile = path.join(section.dir, "report.json");
  if (!existsSync(reportFile)) return null;
  const rows = JSON.parse(readFileSync(reportFile, "utf8"));
  const hasPrev = existsSync(section.prev);
  const widths = new Map();
  const groups = new Map();
  for (const row of rows) {
    if (!widths.has(row.viewport)) widths.set(row.viewport, row.viewportWidth ?? widths.size);
    const cur = sha(path.join(section.dir, row.file));
    const prev = hasPrev ? sha(path.join(section.prev, row.file)) : null;
    const change = !hasPrev ? null : prev === null ? "new" : prev !== cur ? "changed" : null;
    const group = groups.get(row.state) ?? new Map();
    groups.set(row.state, group);
    const pageRow = group.get(row.name) ?? { name: row.name, path: row.path, cells: new Map() };
    group.set(row.name, pageRow);
    pageRow.cells.set(row.viewport, {
      row,
      change,
      img: href(path.join(section.dir, row.file)),
      prevImg: prev ? href(path.join(section.prev, row.file)) : null,
    });
  }
  const viewports = [...widths.entries()].sort((a, b) => a[1] - b[1]).map(([v]) => v);
  return { ...section, hasPrev, viewports, groups };
}

function renderCell(cell) {
  if (!cell) return `<td class="cell empty"></td>`;
  const { row, change } = cell;
  const cls = ["cell", row.flags.length && "flagged", change && "changed"].filter(Boolean).join(" ");
  const badges = row.flags.map((f) => `<span class="badge b-${f}" title="${esc(detail(row, f))}">${f}</span>`);
  if (change) badges.push(`<span class="badge b-change">${change}</span>`);
  const details = row.flags.length
    ? `<details><summary>details</summary><pre>${esc(row.flags.map((f) => `[${f}] ${detail(row, f)}`).join("\n"))}</pre></details>`
    : "";
  const prev = cell.prevImg && change ? ` · <a href="${cell.prevImg}" target="_blank">prev</a>` : "";
  return `<td class="${cls}"><a href="${cell.img}" target="_blank"><img loading="lazy" src="${cell.img}" alt=""></a>
<div class="meta">${badges.join(" ")}<span class="h">${row.height}px${prev}</span></div>${details}</td>`;
}

function renderSection(s) {
  const groups = [...s.groups.entries()].map(([state, pages]) => {
    const trs = [...pages.values()].map((p) => {
      const cells = s.viewports.map((v) => p.cells.get(v));
      const any = (pred) => cells.some((c) => c && pred(c));
      const cls = [any((c) => c.row.flags.length) && "any-flagged", any((c) => c.change) && "any-changed"].filter(Boolean);
      return `<tr class="${cls.join(" ")}"><th><b>${esc(p.name)}</b><br><code>${esc(p.path)}</code></th>${cells.map(renderCell).join("")}</tr>`;
    });
    const all = [...pages.values()].flatMap((p) => [...p.cells.values()]);
    const cls = [all.some((c) => c.row.flags.length) && "any-flagged", all.some((c) => c.change) && "any-changed"].filter(Boolean);
    return `<section class="group ${cls.join(" ")}"><h3>${esc(state)} <small>${pages.size} pages</small></h3>
<table><thead><tr><th></th>${s.viewports.map((v) => `<th>${esc(v)}</th>`).join("")}</tr></thead><tbody>${trs.join("\n")}</tbody></table></section>`;
  });
  const cells = [...s.groups.values()].flatMap((g) => [...g.values()].flatMap((p) => [...p.cells.values()]));
  const byCheck = new Map();
  for (const c of cells) for (const f of c.row.flags) byCheck.set(f, (byCheck.get(f) ?? 0) + 1);
  const summary = [
    `${cells.length} captures`,
    `${cells.filter((c) => c.row.flags.length).length} flagged (${[...byCheck].map(([f, n]) => `${f} ${n}`).join(", ") || "none"})`,
    s.hasPrev ? `${cells.filter((c) => c.change).length} changed since the previous run` : "no previous run to compare",
  ];
  return { html: `<h2>${esc(s.title)}</h2><p class="summary">${summary.join(" · ")}</p>${groups.join("\n")}`, summary };
}

const CSS = `
body{background:#111;color:#ddd;font:13px system-ui,sans-serif;margin:16px}
header{position:sticky;top:0;background:#111;padding:8px 0;z-index:1;border-bottom:1px solid #333}
label{margin-right:16px;cursor:pointer}
table{border-collapse:collapse;margin-bottom:24px}
th,td{border:1px solid #333;padding:6px;vertical-align:top;text-align:left}
tbody th{width:200px;word-break:break-all;font-weight:normal}
code{color:#999;font-size:11px}
a{color:#8ab4f8}
td.cell img{display:block;width:160px;max-height:320px;object-fit:cover;object-position:top;background:#222}
.meta{margin-top:4px;max-width:160px}
.h{color:#777;font-size:11px;margin-left:4px}
.badge{display:inline-block;padding:1px 5px;border-radius:3px;font-size:11px;background:#555;color:#fff;cursor:help;margin:1px 0}
.b-overflow,.b-navigation,.b-overlay{background:#b3261e}
.b-console,.b-requests{background:#b35c00}
.b-targets{background:#6b5b00}
.b-change{background:#1e5bb3}
details{max-width:160px}pre{white-space:pre-wrap;font-size:11px;max-width:480px}
body.f-flagged tr:not(.any-flagged),body.f-changed tr:not(.any-changed),
body.f-flagged section.group:not(.any-flagged),body.f-changed section.group:not(.any-changed){display:none}
body.f-flagged td.cell:not(.flagged)>*,body.f-changed td.cell:not(.changed)>*{visibility:hidden}
`;

const JS = `
for (const [id, cls] of [["f-flagged","f-flagged"],["f-changed","f-changed"]]) {
  const box = document.getElementById(id);
  const apply = () => document.body.classList.toggle(cls, box.checked);
  box.addEventListener("change", apply); apply();
}
`;

const sections = SECTIONS.map(loadSection).filter(Boolean);
if (sections.length === 0) {
  console.error("visual:report: no report.json found — run `npm run test:visual:crawl` first");
  process.exit(1);
}
const rendered = sections.map(renderSection);
mkdirSync(OUT_DIR, { recursive: true });
const out = path.join(OUT_DIR, "index.html");
writeFileSync(
  out,
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Visual report</title><style>${CSS}</style></head><body>
<header><b>Visual report</b> · generated ${esc(new Date().toISOString())} &nbsp;
<label><input type="checkbox" id="f-flagged"> flagged only</label>
<label><input type="checkbox" id="f-changed"> changed since the previous crawl</label></header>
${rendered.map((r) => r.html).join("\n")}
<script>${JS}</script></body></html>`,
);
for (const [i, s] of sections.entries()) console.log(`${s.title}: ${rendered[i].summary.join(" · ")}`);
console.log(`→ ${path.relative(process.cwd(), out)}`);
