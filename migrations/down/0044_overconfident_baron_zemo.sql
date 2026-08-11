-- Down for 0044_overconfident_baron_zemo (chat-driven image Studio tables).
-- Applied by `npm run db:rollback` inside a transaction; idempotent.
-- generated_image rows are NOT touched: studio turns reference images by id
-- with no FK precisely so the library survives thread/schema teardown.
DROP TABLE IF EXISTS "studio_turn";
DROP TABLE IF EXISTS "studio_active";
DROP TABLE IF EXISTS "studio_session";
