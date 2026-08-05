-- Down for 0042_eminent_masque (usage_event.kind CHECK widened with
-- 'task'/'screen' — spend-tracking G1/G3). Applied by `npm run db:rollback`
-- inside a transaction; idempotent. Rows already written with the new kinds
-- would violate the narrow constraint, so they are removed first — they are
-- best-effort observability rows (usage-log.ts), never billing state.
DELETE FROM "usage_event" WHERE kind IN ('task','screen');
ALTER TABLE "usage_event" DROP CONSTRAINT IF EXISTS "usage_event_kind_chk";
ALTER TABLE "usage_event" ADD CONSTRAINT "usage_event_kind_chk" CHECK (kind IN ('chat','summary','extraction'));
