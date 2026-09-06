# OpenRouter provider-routing semantics — measured (2026-09-06)

Phase 0 of the self-adjusting-providers plan. OpenRouter's docs leave five things
unspecified that the design depends on; each was measured with real calls on the
dev managed key (`max_tokens: 10`, `temperature: 0`, `reasoning:{enabled:false}`
unless noted; ≈ 90 calls, < $0.05). Raw JSON of every call: the plan's scratchpad
`or-probe-results.json` (not committed). Model `deepseek/deepseek-v4-pro-0813`
unless noted (19 endpoints on this account).

## Findings

| # | Question | Answer | Evidence |
|---|---|---|---|
| **1** | `max_price` units | **USD per MILLION tokens.** | `{prompt:0.5, completion:1.5}` → 404 (every host ≥ $1.11/M); `{prompt:2, completion:5}` → 200 (Sail Research, Alibaba, GMICloud); a per-token-shaped `{prompt:0.000002}` → 404. |
| **2** | What a `max_price` miss returns | **HTTP 404**, not 503. Body: `{"error":{"message":"No endpoints found that satisfy the max price for this request","code":404,"metadata":{"routing_funnel":[{"step":"Initial Endpoints","endpoint_count":19}],"failed_routing_step":"Filter by Max Price"}}}` | P1a, P1c, P7a, P7c — identical shape on three models. The classifier sniffs `failed_routing_step` / "satisfy the max price". |
| **3** | Does `max_price` filter BEFORE `order`? | **Yes.** `order:[phala]` ($1.45) + `max_price:{prompt:1.4}` + `allow_fallbacks:true` → **Novita 5/5**; the pinned host is filtered out and routing falls through. With `allow_fallbacks:false` → 404 `"No endpoints found for deepseek/deepseek-v4-pro-0813."` with funnel `19 → Filter by Max Price 18 → Filter by Guardrails 17 → Filter by Fallback 0`. | P2, P2b |
| **4** | `order` vs `sort` | **`order` wins** (or `sort` is ignored when `order` is present): `order:[phala]` + `sort:"latency"` → Phala 5/5, same as `order` alone. | P3, P3b |
| **5** | `require_parameters` and a `0` penalty | **A `0` penalty counts as "specified".** With `frequency_penalty:0, presence_penalty:0` + `require_parameters:true` (n=10): Fireworks, Parasail, NextBit, Novita, BaseTen, Alibaba, DeepInfra, CoreWeave — no host that lacks `frequency_penalty` in `supported_parameters`. With the penalties omitted (n=10): Baidu appears (it lacks them). | P4a, P4b — consistent with the docs; the app must omit zero-valued penalties. |
| **6** | `require_parameters` + structured output | Restricts to hosts listing `structured_outputs`: Cloudflare, Sail Research, DeepInfra, Alibaba, Parasail (n=6); BaseTen/Novita (no `structured_outputs`) never served. | P4c |
| **7** | `data_collection:"deny"` | Routes normally (Sail Research 10/10 at this hour). | P5 |
| **8** | `sort:"latency"` vs default | No visible difference in this sample — both Sail Research 10/10, ~500 ms. (`require_parameters` calls, minutes earlier, spread across 8 hosts; default routing at this hour concentrated on one. Not investigated.) | P6a, P6b |
| **9** | Other models | Same 404 shape on `z-ai/glm-5.2` (32 endpoints; funnel shows an extra `Filter by Regional Surcharge 32 → 31` step) and `xiaomi/mimo-v2.5` (5 endpoints). `max_price:{prompt:1}` on mimo routed to **GMICloud** (the 67 %-uptime host) at 3–5.7 s — price filters, quality does not. | P7 |

## Design consequences (applied in Phase 1–2)

- `deriveRouting()` emits `max_price` in $/M, computed from the estimate; omits `sort` when `order` is present.
- `classifyUpstreamError` gains `routing_unavailable`, sniffed on `failed_routing_step` /
  "No endpoints found" **before** the status branches — it is a 404, which today would read
  as a bad model id.
- The app omits `frequency_penalty` / `presence_penalty` when they are 0.
- Per-shape eligibility in `check:catalog` uses `supported_parameters ⊇ {params the shape sends}`,
  which finding 5–6 confirms is how OpenRouter filters.
- A `max_price` miss on a pinned host with `allow_fallbacks:false` is a hard 404 — one more
  reason the two-host rule keeps fallbacks ON.
