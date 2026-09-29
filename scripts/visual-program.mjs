#!/usr/bin/env node
/**
 * visual-program — runs the visual-testing program's session prompts
 * unattended, one fresh headless Claude Code session per prompt.
 *
 *   node scripts/visual-program.mjs --dry-run      parse + preflight, run nothing
 *   caffeinate -i node scripts/visual-program.mjs  run until done / blocked / failed
 *   node scripts/visual-program.mjs --status       tracker + blocked state
 *   node scripts/visual-program.mjs --once         run exactly one session, then stop
 *   node scripts/visual-program.mjs --only 5b      run only that step (deps must be ticked)
 *
 * Other flags:
 *   --doc <path>          prompts doc     (default docs/testing/visual-testing-prompts.md)
 *   --decisions <path>    decisions file  (default docs/testing/visual-decisions.md)
 *   --branch <name>       required branch (default visual-regression)
 *   --max-cost <usd>      token-cost cap per session run (default 200; 0 = none)
 *   --timeout-hours <h>   kill a session that runs longer (default 8)
 *   --max-fix-rounds <n>  cap for repeatable steps without a checklist (default 8)
 *   --max-plan-reviews <n> review rounds per plan before stopping (default 3 = 2 revisions)
 *   --reviewer-model <id> plan reviewer model (default claude-opus-5-5; effort via --reviewer-effort)
 *   --no-notify           no macOS notifications
 *
 * The prompts doc is the single source of truth: the tracker (what's done),
 * each "## Prompt <id>" section's Model/Thinking/Mode line and ```text block,
 * the in-block checklists of repeatable prompts, and the dependency table in
 * Notes. Each session ticks its own item and commits (decisions D2); this
 * script only verifies that it did.
 *
 * Plan-mode prompts: plan session (--permission-mode plan) → reviewer session
 * (fresh, plan mode, read-only) → execute by RESUMING the plan session with
 * permissions bypassed. Up to --max-plan-reviews review rounds; if the last one
 * still says "revise", the driver stops and a re-run resumes that same plan
 * session with the last review's feedback (no fresh, paid re-plan).
 *
 * Exit codes: 0 all done · 1 failure · 3 blocked on the user (answer in the
 * decisions file under "### <id>", then re-run) · 4 bad setup.
 * State and logs: .visual/program/ (gitignored).
 */
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// ── args ────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : dflt;
};
const num = (name, dflt) => {
  const n = Number(opt(name, String(dflt)));
  return Number.isFinite(n) ? n : dflt;
};

const ROOT = git(["rev-parse", "--show-toplevel"]).trim() || process.cwd();
const DOC = join(ROOT, opt("doc", "docs/testing/visual-testing-prompts.md"));
const DECISIONS = join(ROOT, opt("decisions", "docs/testing/visual-decisions.md"));
const BRANCH = opt("branch", "visual-regression");
const MAX_COST = num("max-cost", 200);
const TIMEOUT_MS = num("timeout-hours", 8) * 3600_000;
const MAX_ROUNDS = num("max-fix-rounds", 8);
const MAX_REVIEWS = num("max-plan-reviews", 3);
const NOTIFY = !flag("no-notify");
const STATE_DIR = join(ROOT, ".visual/program");
const LOG_DIR = join(STATE_DIR, "logs");
const STATE_FILE = join(STATE_DIR, "state.json");
const SUMMARY = join(STATE_DIR, "program.log");

// "Fable 5.1" → model id. Unknown names fail the dry-run, never silently.
const MODELS = {
  "fable 5.1": "claude-fable-5-1",
  "opus 5.5": "claude-opus-5-5",
  "sonnet 5": "claude-sonnet-5",
  "haiku 4.5": "claude-haiku-4-5-20251001",
};
const REVIEWER = { model: opt("reviewer-model", "claude-opus-5-5"), effort: opt("reviewer-effort", "high") };
const EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);

// ── schemas for structured session results ─────────────────────────────────
const STATUS_SCHEMA = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["done", "blocked", "failed"] },
    summary: { type: "string" },
    questions: { type: "array", items: { type: "string" } },
    assumptions: { type: "array", items: { type: "string" } },
    remaining_open_findings: { type: "integer" },
  },
  required: ["status", "summary", "questions", "assumptions"],
};
const PLAN_SCHEMA = {
  type: "object",
  properties: {
    plan: { type: "string" },
    questions: {
      type: "array",
      items: {
        type: "object",
        properties: { question: { type: "string" }, proposed_default: { type: "string" } },
        required: ["question", "proposed_default"],
      },
    },
  },
  required: ["plan", "questions"],
};
const REVIEW_SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["approve", "revise", "escalate"] },
    feedback: { type: "string" },
    answers: {
      type: "array",
      items: {
        type: "object",
        properties: { question: { type: "string" }, answer: { type: "string" } },
        required: ["question", "answer"],
      },
    },
    user_questions: { type: "array", items: { type: "string" } },
  },
  required: ["verdict", "feedback", "answers", "user_questions"],
};

// ── the unattended contract appended to every prompt ───────────────────────
const UNATTENDED = `

UNATTENDED RUN (added by scripts/visual-program.mjs)
- Nobody is watching and nobody can answer questions, so never ask. First
  read ${rel(DECISIONS)}: it holds the user's standing answers, and it
  overrides any "ask the user" above.
- For anything with a sensible default, decide it, and record it under
  "Assumptions" in your Session log entry.
- Return "blocked" ONLY for what the decisions file's D12 lists as escalating.
  If you do: first leave the tree consistent and commit the finished part (as
  D2 allows), don't tick your item, and put each question in "questions".
- Finish the handoff completely: tick your tracker item (or your checklist
  item, for a repeatable prompt), append the Session log entry, and commit as
  the decisions file allows. The working tree must be clean when you finish.
- Stop every server or background process you started.
- Never end your turn while work is still running. In this headless mode an
  ended turn IS your final answer: you get forced to return the status object
  at once, and background work dies with the session. So run crawls, test
  suites and servers in the FOREGROUND (Bash run_in_background: false; raise
  timeout up to 600000 ms, or split a long crawl into several foreground
  calls), and spawn subagents in the foreground (never run_in_background).
  Several foreground subagents in ONE message still run in parallel.
- Your final answer is the status object. Return "done" only if your item is
  ticked AND the work is committed; otherwise "failed", with the reason in
  "summary". For fix rounds, set remaining_open_findings to the number of
  open broken + degraded findings left; a committed round that lowered it is
  "done" even though "7." stays unticked (the loop counts that as progress).`;

// ── parsing the prompts doc ─────────────────────────────────────────────────
function parseDoc(text) {
  const tracker = new Map(); // id → { ticked, title }
  const trackerRe = /^- \[( |x)\] (\w+)\. (.+)$/gm;
  for (const m of text.matchAll(trackerRe)) {
    const [, box, id, title] = m;
    if (id && !tracker.has(id)) tracker.set(id, { ticked: box === "x", title: title ?? "" });
  }
  const prompts = new Map();
  const sections = text.split(/^## Prompt /m).slice(1);
  for (const sec of sections) {
    const id = sec.split(/\s/, 1)[0] ?? "";
    const meta = /\*\*Model:\*\*\s*([^·]+?)\s*·\s*\*\*Thinking:\*\*\s*(\w+)\s*·\s*\*\*Mode:\*\*\s*([^.\n]+)/.exec(sec);
    const block = /```text\n([\s\S]*?)\n```/.exec(sec);
    const body = block?.[1] ?? "";
    const items = [...body.matchAll(/^- \[( |x)\] /gm)];
    prompts.set(id, {
      id,
      modelName: meta?.[1]?.trim() ?? "",
      model: MODELS[(meta?.[1] ?? "").trim().toLowerCase()],
      effort: (meta?.[2] ?? "").toLowerCase(),
      plan: /^plan mode/i.test((meta?.[3] ?? "").trim()),
      body,
      checklist: items.length ? { total: items.length, done: items.filter((m) => m[1] === "x").length } : null,
    });
  }
  const deps = new Map();
  const notes = text.split(/^## Notes/m)[1] ?? "";
  for (const m of notes.matchAll(/^\s*\|\s*(\w+)\s*\|\s*([^|]+?)\s*\|\s*$/gm)) {
    const [, id, need] = m;
    if (!id || id === "Session" || !prompts.has(id)) continue;
    deps.set(id, (need ?? "").split(/,|\band\b/).map((s) => s.trim()).filter((s) => /^\w+$/.test(s)));
  }
  return { tracker, prompts, deps };
}

function load() {
  return parseDoc(readFileSync(DOC, "utf8"));
}

function validate(doc) {
  const problems = [];
  for (const [id, t] of doc.tracker) {
    if (t.ticked) continue;
    const p = doc.prompts.get(id);
    if (!p) { problems.push(`${id}: in the tracker but no "## Prompt ${id}" section`); continue; }
    if (!p.model) problems.push(`${id}: unknown model "${p.modelName}" (add it to MODELS)`);
    if (!EFFORTS.has(p.effort)) problems.push(`${id}: unknown thinking level "${p.effort}"`);
    if (!p.body.trim()) problems.push(`${id}: no \`\`\`text block`);
    if (!doc.deps.has(id)) problems.push(`${id}: missing from the Notes dependency table`);
    for (const d of doc.deps.get(id) ?? []) if (!doc.tracker.has(d)) problems.push(`${id}: depends on unknown "${d}"`);
  }
  return problems;
}

// ── state ──────────────────────────────────────────────────────────────────
function readState() {
  try {
    const parsed = JSON.parse(readFileSync(STATE_FILE, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
function writeState(s) {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(s, null, 2));
}

// ── helpers ────────────────────────────────────────────────────────────────
function git(args) {
  const r = spawnSync("git", args, { cwd: process.cwd(), encoding: "utf8" });
  return r.status === 0 ? r.stdout : "";
}
function rel(p) {
  return p.startsWith(ROOT + "/") ? p.slice(ROOT.length + 1) : p;
}
function stamp() {
  return new Date().toISOString().replace(/\.\d+Z$/, "Z");
}
function say(line) {
  const l = `[${stamp()}] ${line}`;
  console.log(l);
  mkdirSync(STATE_DIR, { recursive: true });
  appendFileSync(SUMMARY, l + "\n");
}
function notify(title, message) {
  say(`NOTIFY ${title}: ${message}`);
  if (!NOTIFY || process.platform !== "darwin") return;
  const esc = (s) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').slice(0, 220);
  spawnSync("osascript", ["-e", `display notification "${esc(message)}" with title "${esc(title)}" sound name "Glass"`]);
}
function dirty() {
  return git(["status", "--porcelain"]).trim();
}
function head() {
  return git(["rev-parse", "HEAD"]).trim();
}
function branch() {
  return git(["rev-parse", "--abbrev-ref", "HEAD"]).trim();
}
function answersFor(id) {
  const text = existsSync(DECISIONS) ? readFileSync(DECISIONS, "utf8") : "";
  const after = text.split("<!-- answers go below this line -->")[1] ?? "";
  const m = new RegExp(`^###\\s+${id}\\b[^\\n]*\\n([\\s\\S]*?)(?=^###\\s|$(?![\\s\\S]))`, "m").exec(after);
  return (m?.[1] ?? "").trim();
}

/** One headless Claude Code session. Resolves { ok, out, cost, sessionId, reason }. */
function claude(label, prompt, { model, effort, mode, schema, resume }) {
  const base = join(LOG_DIR, `${stamp().replace(/[:]/g, "")}-${label}`);
  mkdirSync(LOG_DIR, { recursive: true });
  const args = ["-p", prompt, "--model", model, "--effort", effort, "--permission-mode", mode,
    "--disallowedTools", "AskUserQuestion", "--output-format", "json"];
  if (schema) args.push("--json-schema", JSON.stringify(schema));
  if (MAX_COST > 0) args.push("--max-budget-usd", String(MAX_COST));
  if (resume) args.push("--resume", resume);
  writeFileSync(base + ".prompt.txt", prompt);
  say(`  ▶ ${label} (${model}, effort ${effort}, ${mode}${resume ? `, resume ${resume.slice(0, 8)}` : ""})`);
  return new Promise((resolve) => {
    const child = spawn("claude", args, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => appendFileSync(base + ".stderr.txt", d));
    const timer = setTimeout(() => { say(`  ⏱ ${label}: timeout, killing`); child.kill("SIGTERM"); }, TIMEOUT_MS);
    child.on("close", (code) => {
      clearTimeout(timer);
      writeFileSync(base + ".json", stdout);
      let res = null;
      try { res = JSON.parse(stdout); } catch { /* reported below */ }
      const cost = typeof res?.total_cost_usd === "number" ? res.total_cost_usd : 0;
      const sessionId = typeof res?.session_id === "string" ? res.session_id : resume ?? null;
      const ok = code === 0 && res !== null && res.is_error !== true && res.subtype === "success";
      const out = res?.structured_output ?? null;
      const reason = ok ? "" : `exit ${code}, ${res?.subtype ?? "no JSON result"}${res?.api_error_status ? `, api ${res.api_error_status}` : ""}`;
      say(`  ◀ ${label}: ${ok ? "ok" : "FAILED " + reason} · $${cost.toFixed(2)} · log ${rel(base)}.json`);
      const st = readState();
      st.totalCostUsd = (st.totalCostUsd ?? 0) + cost;
      writeState(st);
      resolve({ ok, out, cost, sessionId, reason });
    });
  });
}

// ── one session run of one step ────────────────────────────────────────────
async function runStep(p, round, resumeWith, carry) {
  const label = `${p.id}-r${round}`;
  const exec = { model: p.model, effort: p.effort, mode: "bypassPermissions", schema: STATUS_SCHEMA };

  if (resumeWith) {
    return claude(`${label}-answered`, `The user answered your blocked questions:\n\n${resumeWith.answers}\n\nContinue the session with these answers.${UNATTENDED}`,
      { ...exec, resume: resumeWith.sessionId });
  }
  if (!p.plan) return claude(label, p.body + UNATTENDED, exec);

  // plan → review → (revise once) → execute by resuming the plan session
  const planPrompt = `${p.body}${UNATTENDED}

PLAN PHASE: you are in plan mode. Investigate as much as you need (read code,
run read-only commands), then return the complete implementation plan for
this session. List every open question with the default you propose.`;
  const replan = (sessionId, feedback, tag) => claude(`${label}-${tag}`, `An independent reviewer asked for a revision:

${feedback}

Revise the plan to address every point, and return the complete revised plan.`, { model: p.model, effort: p.effort, mode: "plan", schema: PLAN_SCHEMA, resume: sessionId });

  let plan = carry
    ? await replan(carry.sessionId, carry.feedback, "replan-resumed")
    : await claude(`${label}-plan`, planPrompt, { model: p.model, effort: p.effort, mode: "plan", schema: PLAN_SCHEMA });
  if (!plan.ok || !plan.out) return { ...plan, ok: false };

  let lastFeedback = "";
  for (let attempt = 1; attempt <= MAX_REVIEWS; attempt++) {
    const review = await claude(`${label}-review${attempt}`, reviewPrompt(p, plan.out), { ...REVIEWER, mode: "plan", schema: REVIEW_SCHEMA });
    if (!review.ok || !review.out) return { ...review, ok: false };
    const r = review.out;
    if (r.verdict === "escalate") {
      return { ok: true, sessionId: plan.sessionId, out: { status: "blocked", summary: `plan review escalated: ${r.feedback}`, questions: r.user_questions, assumptions: [] } };
    }
    if (r.verdict === "approve") {
      const answers = r.answers.map((a) => `- Q: ${a.question}\n  A: ${a.answer}`).join("\n") || "- (none)";
      return claude(`${label}-execute`, `The plan was APPROVED by an independent reviewer.

Reviewer notes — any "required" adjustment in them is MANDATORY, fold it in as you execute:
${r.feedback}

Answers to your open questions (use these; any question not listed takes your proposed default):
${answers}

Execute the approved plan now, completely, following the original prompt.${UNATTENDED}`, { ...exec, resume: plan.sessionId });
    }
    lastFeedback = r.feedback;
    if (attempt === MAX_REVIEWS) break;
    plan = await replan(plan.sessionId, r.feedback, `replan${attempt}`);
    if (!plan.ok || !plan.out) return { ...plan, ok: false };
  }
  return { ok: false, sessionId: plan.sessionId, reason: `plan still needs revision after ${MAX_REVIEWS} reviews`, out: null,
    planRejected: { sessionId: plan.sessionId, feedback: lastFeedback } };
}

function reviewPrompt(p, planOut) {
  const qs = planOut.questions.map((q) => `- ${q.question} (proposed default: ${q.proposed_default})`).join("\n") || "- (none)";
  return `You are the independent plan reviewer for one session of the visual-testing
program in this repo (see ${rel(DOC)}). You review; you change nothing.

The user's standing decisions are in ${rel(DECISIONS)}. Read them first.

THE SESSION'S PROMPT:
<<<PROMPT
${p.body}
PROMPT>>>

THE PLAN IT PROPOSES:
<<<PLAN
${planOut.plan}
PLAN>>>

ITS OPEN QUESTIONS:
${qs}

Check the plan against the prompt, the decisions file and the repo's rules
(CLAUDE.md). Verify its factual claims about the code by reading the code;
don't trust it. Look for: missing required steps, violated constraints, unsafe
actions, and verification steps that wouldn't actually prove anything.

Verdict:
- "approve": the plan is sound and safe. If it needs adjustments the executor
  can apply from your notes alone (a missed edge case, a stricter check, a
  correction to one step), APPROVE and list them in feedback as "Required:"
  items. The executor must apply them.
- "revise": only when the plan is wrong at its core (a wrong design, a
  violated decision, an unsafe action), so executing it with notes would
  still produce wrong work. Say exactly what to change.
- "escalate": ONLY when a decision the user must make (the decisions file's D12
  list) is unresolved. Put those questions in user_questions.
Answer every open question you can, from the prompt, the decisions and the
code, in "answers". Questions left out of "answers" take the planner's
proposed default.`;
}

// ── main loop ──────────────────────────────────────────────────────────────
async function main() {
  if (!existsSync(DOC)) { console.error(`no prompts doc at ${DOC}`); process.exit(4); }
  const doc = load();
  const problems = validate(doc);

  if (flag("status")) {
    for (const [id, t] of doc.tracker) {
      const p = doc.prompts.get(id);
      const cl = p?.checklist ? ` (${p.checklist.done}/${p.checklist.total})` : "";
      console.log(`${t.ticked ? "✔" : "·"} ${id}. ${t.title}${cl}`);
    }
    const st = readState();
    if (st.blocked) console.log(`\nBLOCKED on ${st.blocked.id}:\n- ${st.blocked.questions.join("\n- ")}\nAnswer under "### ${st.blocked.id}" in ${rel(DECISIONS)}, then re-run.`);
    console.log(`\nSession token cost so far: $${(st.totalCostUsd ?? 0).toFixed(2)}`);
    return;
  }

  if (problems.length) { console.error("Prompts doc problems:\n- " + problems.join("\n- ")); process.exit(4); }
  const todo = [...doc.tracker].filter(([, t]) => !t.ticked).map(([id]) => id);
  const only = opt("only", null);

  // Answering a blocked question edits the decisions file. When that is the
  // ONLY change in the tree, commit it so the clean-tree gates below hold.
  const changed = git(["status", "--porcelain"]).split("\n").filter(Boolean).map((l) => l.slice(3).trim());
  if (!flag("dry-run") && changed.length === 1 && changed[0] === rel(DECISIONS) && branch() === BRANCH) {
    git(["add", "--", rel(DECISIONS)]);
    git(["commit", "-m", "docs(testing): record answers for the visual-testing program", "--", rel(DECISIONS)]);
    say(`committed your edit to ${rel(DECISIONS)}`);
  }

  // preflight
  const pre = [];
  if (spawnSync("claude", ["--version"], { encoding: "utf8" }).status !== 0) pre.push("`claude` CLI not found");
  if (!existsSync(DECISIONS)) pre.push(`no decisions file at ${rel(DECISIONS)}`);
  if (branch() !== BRANCH) pre.push(`on branch "${branch()}", not "${BRANCH}" (git switch -c ${BRANCH})`);
  if (dirty()) pre.push("working tree is not clean (commit or stash first)");

  if (flag("dry-run")) {
    console.log(`Doc: ${rel(DOC)}\nDecisions: ${rel(DECISIONS)}\nBranch required: ${BRANCH}\n`);
    for (const id of todo) {
      const p = doc.prompts.get(id);
      if (!p) continue;
      const loop = p.checklist ? ` · repeat until ${p.checklist.total} checklist items (${p.checklist.done} done)` : /repeatable/i.test(doc.tracker.get(id)?.title ?? "") ? ` · repeat until ticked (≤${MAX_ROUNDS} rounds)` : "";
      console.log(`${id}  ${p.model} · ${p.effort} · ${p.plan ? "plan → review → execute" : "delegate"} · needs [${(doc.deps.get(id) ?? []).join(", ") || "—"}]${loop}`);
    }
    console.log(pre.length ? `\nPreflight would STOP:\n- ${pre.join("\n- ")}` : "\nPreflight OK.");
    return;
  }
  if (pre.length) { console.error("Preflight failed:\n- " + pre.join("\n- ")); process.exit(4); }

  say(`visual-program start · ${todo.length} step(s) open · branch ${BRANCH}`);
  for (const id of todo) {
    if (only && id !== only) continue;
    let cur = load();
    if (cur.tracker.get(id)?.ticked) continue;
    const missing = (cur.deps.get(id) ?? []).filter((d) => !cur.tracker.get(d)?.ticked);
    if (missing.length) {
      notify("visual-program stopped", `${id} needs ${missing.join(", ")} first`);
      process.exit(1);
    }
    let round = 0;
    let lastRemaining = Infinity;
    while (!load().tracker.get(id)?.ticked) {
      round += 1;
      const p = load().prompts.get(id);
      if (!p) process.exit(4);
      const cap = p.checklist ? p.checklist.total + 2 : /repeatable/i.test(cur.tracker.get(id)?.title ?? "") ? MAX_ROUNDS : 2;
      if (round > cap) { notify("visual-program stopped", `${id}: no completion after ${cap} rounds`); process.exit(1); }
      if (dirty()) { notify("visual-program stopped", `${id}: working tree dirty before the run`); process.exit(1); }

      const st = readState();
      let resumeWith = null;
      if (st.blocked?.id === id) {
        const answers = answersFor(id);
        if (!answers) { notify("visual-program waiting", `${id} is blocked — answer under "### ${id}" in the decisions file`); process.exit(3); }
        resumeWith = { sessionId: st.blocked.sessionId, answers };
      }
      const carry = st.planRejected?.id === id ? st.planRejected : null;
      if (carry) { const s3 = readState(); delete s3.planRejected; writeState(s3); }
      const before = { head: head(), done: p.checklist?.done ?? 0 };
      say(`STEP ${id} · round ${round}${resumeWith ? " · resuming with your answers" : ""}${carry ? " · resuming the rejected plan" : ""}`);
      const res = await runStep(p, round, resumeWith, carry);
      if (resumeWith) { const s2 = readState(); delete s2.blocked; writeState(s2); }

      if (res.out?.status === "blocked") {
        const s2 = readState();
        s2.blocked = { id, sessionId: res.sessionId, questions: res.out.questions, at: stamp() };
        writeState(s2);
        notify("visual-program needs you", `${id} blocked: ${res.out.questions[0] ?? res.out.summary}`);
        console.log(`\nBLOCKED on ${id}:\n- ${res.out.questions.join("\n- ")}\n\nAnswer under "### ${id}" at the end of ${rel(DECISIONS)}, then re-run.`);
        process.exit(3);
      }
      if (res.planRejected) {
        const s2 = readState();
        s2.planRejected = { id, ...res.planRejected, at: stamp() };
        writeState(s2);
        notify("visual-program stopped", `${id}: plan still needs revision after ${MAX_REVIEWS} reviews — re-run to resume it, or read the review log`);
        process.exit(1);
      }
      if (!res.ok || res.out?.status !== "done") {
        notify("visual-program failed", `${id}: ${res.out?.summary ?? res.reason ?? "no status"}`);
        process.exit(1);
      }

      // a session that forgot to commit gets one nudge on the same session
      if (dirty() && res.sessionId) {
        say(`  ${id}: tree dirty after the session — asking it to commit`);
        await claude(`${id}-r${round}-commit`, `The working tree is not clean. Finish your handoff: commit your work as the decisions file allows, then return the status object again.`,
          { model: p.model, effort: "low", mode: "bypassPermissions", schema: STATUS_SCHEMA, resume: res.sessionId });
      }
      if (dirty()) { notify("visual-program failed", `${id}: working tree still dirty after the session`); process.exit(1); }

      cur = load();
      const after = cur.prompts.get(id);
      const progressed =
        cur.tracker.get(id)?.ticked ||
        (p.checklist && (after?.checklist?.done ?? 0) > before.done) ||
        (!p.checklist && typeof res.out.remaining_open_findings === "number" && res.out.remaining_open_findings < lastRemaining);
      if (!progressed || head() === before.head) {
        notify("visual-program failed", `${id}: session reported done but ticked nothing new / committed nothing`);
        process.exit(1);
      }
      if (typeof res.out.remaining_open_findings === "number") lastRemaining = res.out.remaining_open_findings;
      say(`  ${id}: ${res.out.summary.slice(0, 300)}`);
      if (res.out.assumptions.length) say(`  ${id} assumptions: ${res.out.assumptions.join(" | ").slice(0, 600)}`);
      if (flag("once")) { say("--once: stopping after one session"); return; }
    }
    say(`✔ ${id} done`);
    if (only) break;
  }
  const st = readState();
  const left = [...load().tracker].filter(([, t]) => !t.ticked).length;
  notify("visual-program finished", left ? `${left} step(s) still open` : `all steps done · $${(st.totalCostUsd ?? 0).toFixed(2)} session cost`);
}

main().catch((err) => {
  notify("visual-program crashed", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
