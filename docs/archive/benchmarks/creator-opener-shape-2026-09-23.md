# Creator opener shape — asterisk actions + reply-band length (2026-09-23)

**Question.** The owner reported replies on a built character (`meta6qtiwx64`,
Lena Bjornsen) as too short and without `*asterisk*` actions, although the chat
reply cap was Max and the style guard asks for asterisks on every turn.

**Diagnosis.** Nothing truncated: 28 turns on `char-deep-0813`, every one
`finish_reason=stop`, 125–259 completion tokens, 0 reasoning tokens, replies
95–201 words, 1/29 with an asterisk. The format the replies copied was the
card's `first_mes` — prose narration with quoted speech, no asterisks, 96
words — which the creator's `creator_build_opening` template had asked for
("3 to 6 sentences", no asterisk instruction). The opener is seeded into the
thread as the character's own first turn, so the chat model reads it as its
own prior output and copies it over the style guard (one sentence at the top
of an 8k prompt) and over `mes_example` (a labelled system block; not dropped —
the fixed block was ~2k of 8192).

**Change.** One `OPENER_SHAPE` string in `src/lib/prompts/tasks.ts`, placed
inside the `firstMessage` and `alternateGreetings` field definitions (the
2026-09-07 lesson: a trailing rule adds nothing, the field spec is what the
writer reads): 3–5 short paragraphs, roughly 200–350 words (the reply corpus'
p25–p75 band), actions in `*asterisks*`, speech in `"double quotes"`.
`creator_build_dialogue` untouched (measured no-object fragility on glm-5.2).
Output caps 1400/1000 → 1800 for both stages.

## Creator side — Lena's real blueprint, glm-5.2 (`char-concept`), n=4 per cell

| stage | template | words min/med/max | paragraphs (med) | with ≥1 `*action*` | contract |
|---|---|---|---|---|---|
| opening | old | 97 / 109 / 115 | 1 | 0/4 | 4/4 |
| opening | new | 195 / 217 / 229 | 7 | 4/4 | 4/4 |
| greetings (×2) | old | 124 / 138 / 175 | 1 | 1/8 | 4/4 |
| greetings (×2) | new | 228 / 260 / 280 | 5 | 8/8 | 4/4 |

No single-quoted dialogue in any new sample (0/12); spend $0.048.

## Chat side — same Lena card, old vs new opener, `char-deep-0813` at Max

3 fresh chats × 3 scripted user turns per opener (short bare-prose turns, the
owner's input register), isolated server, real inference.

| opener | opener words / `*` | reply words min/med/max | replies with ≥1 `*action*` |
|---|---|---|---|
| old | 110 / 0 | 108 / 159 / 267 | 6/9 (turn 1 of each chat: 0/3) |
| new | 219 / 4 | 100 / 157 / 280 | 9/9 |

**Result.** The format claim holds: behind the new opener every reply uses
asterisk actions from the first turn (the old opener gets there by turn 2–3
in this harness, and never did in the owner's real 29-turn chat). The LENGTH
claim does not hold at n=9: the reply median is unchanged (159 → 157). A
longer opener does not by itself lengthen replies on this model; reply
length tracks the user's short turns and the style guard's Max clause, which
is a ceiling with no floor ("as long as the scene needs").

**Left open.** If longer replies at Max are wanted, the lever is the Max
clause in `replyLengthPhrase` (`composer.ts`) — a floor such as "at least
three paragraphs" — measured with `npm run prompt:ab` before merge. That
changes every chat on Max, so it is an owner decision, not part of this
change.

Harness: scratch scripts (opener A/B via `runPlaygroundTest` with the DB
active vs code-seed template; chat A/B modelled on
`scripts/reply-length-e2e.mjs`), results not committed.
