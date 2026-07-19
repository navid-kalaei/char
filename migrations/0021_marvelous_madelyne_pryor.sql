-- Fragility sweep 2026-07-19 #9: chat_memory_entity had no unique index on
-- (chat_id, name), and the truncation-recovery applyExtraction path raced the
-- advisory-locked commit path's SELECT→match→INSERT, so concurrent extraction
-- could insert duplicate entities. Before creating the index, MERGE existing
-- duplicates deterministically. Keeper per (chat_id, name) group: user-origin
-- first (user canon wins), then pinned, then oldest (created_at, id) — the row
-- the app's oldest-wins matcher has been maintaining, so newer twins are the
-- stale race artifacts. Fold from the losers: MAX salience (a twin
-- double-counted mentions — never SUM), MIN first_seen / MAX last_seen,
-- pinned OR, first non-null promoted_to by the same rank, distinct alias
-- union. Description/state stay the keeper's. Grouping is per chat_id and a
-- chat belongs to exactly one user, so the merge can never cross tenants.
-- Idempotent: with no duplicate groups every branch is a no-op.
WITH ranked AS (
  SELECT id, chat_id, name, aliases, promoted_to, salience,
         first_seen_seq, last_seen_seq, pinned, updated_at,
         row_number() OVER (
           PARTITION BY chat_id, name
           ORDER BY (origin = 'user') DESC, pinned DESC, created_at ASC, id ASC
         ) AS rn,
         count(*) OVER (PARTITION BY chat_id, name) AS n
  FROM chat_memory_entity
),
dupes AS (SELECT * FROM ranked WHERE n > 1),
merged AS (
  SELECT chat_id, name,
         max(salience) AS salience,
         min(first_seen_seq) AS first_seen_seq,
         max(last_seen_seq) AS last_seen_seq,
         bool_or(pinned) AS pinned,
         max(updated_at) AS updated_at,
         (array_remove(array_agg(promoted_to ORDER BY rn), NULL))[1] AS promoted_to
  FROM dupes
  GROUP BY chat_id, name
),
alias_union AS (
  SELECT d.chat_id, d.name, array_agg(DISTINCT a ORDER BY a) AS aliases
  FROM dupes d, unnest(d.aliases) AS a
  GROUP BY d.chat_id, d.name
),
folded AS (
  UPDATE chat_memory_entity e
  SET salience = m.salience,
      first_seen_seq = m.first_seen_seq,
      last_seen_seq = m.last_seen_seq,
      pinned = m.pinned,
      updated_at = m.updated_at,
      promoted_to = m.promoted_to,
      aliases = coalesce(au.aliases, e.aliases)
  FROM dupes k
  JOIN merged m ON m.chat_id = k.chat_id AND m.name = k.name
  LEFT JOIN alias_union au ON au.chat_id = k.chat_id AND au.name = k.name
  WHERE k.rn = 1 AND e.id = k.id
  RETURNING e.id
)
DELETE FROM chat_memory_entity e
USING dupes l
WHERE l.rn > 1 AND e.id = l.id;
--> statement-breakpoint
CREATE UNIQUE INDEX "chat_memory_entity_chat_name_key" ON "chat_memory_entity" USING btree ("chat_id","name");
