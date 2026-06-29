#!/usr/bin/env node
// Regenerate data/model-context-windows.json from OpenRouter's PUBLIC /models
// catalog (no API key). This is the OFFLINE FALLBACK the token-budget code uses
// when the live fetch is cold or unreachable — real provider data, not guessed
// regex patterns. Run periodically: `node scripts/fetch-model-windows.mjs`.
import { writeFile } from "node:fs/promises";

const ENDPOINT = "https://openrouter.ai/api/v1/models";
const OUT = new URL("../data/model-context-windows.json", import.meta.url);

const res = await fetch(ENDPOINT, { headers: { Accept: "application/json" } });
if (!res.ok) throw new Error(`OpenRouter /models ${res.status}`);
const { data } = await res.json();
if (!Array.isArray(data)) throw new Error("unexpected payload");

const models = {};
for (const m of data) {
  const id = typeof m.id === "string" ? m.id.toLowerCase() : "";
  const c = Number(m.context_length);
  if (!id || !Number.isFinite(c) || c <= 0) continue;
  const o = Number(m.top_provider?.max_completion_tokens);
  models[id] = { c, o: Number.isFinite(o) && o > 0 ? o : null };
}

const payload = { generatedAt: new Date().toISOString(), source: "openrouter", models };
await writeFile(OUT, JSON.stringify(payload, null, 0) + "\n");
console.log(`wrote ${Object.keys(models).length} models -> data/model-context-windows.json`);
