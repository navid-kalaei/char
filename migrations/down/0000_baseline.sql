-- Down for 0000_baseline. NUCLEAR: drops every app-owned table (CASCADE takes
-- their FKs/indexes/constraints) and the pgvector extension. Does NOT touch the
-- Better-Auth-owned tables (user/session/account/verification/rateLimit). After
-- this the only way forward is `npm run db:migrate` (re-apply) — for real data
-- recovery prefer a backup restore over rolling the baseline back.
DROP TABLE IF EXISTS
  "chat_deleted", "chat_archive", "vector_memory", "webhook_event",
  "wallet_reserve", "wallet_ledger", "wallet", "payment_topup", "payment_customer",
  "clawback_review", "chat_rate_hit", "analytics_event", "usage_event", "user_secret",
  "deleted_account_audit", "char_health", "user_settings", "app_settings",
  "persona_pref", "persona", "lorebook_entry", "lorebook_character", "lorebook",
  "published_character", "character_pointer", "character_imported", "character_card",
  "character_archive", "message_swipe", "chat_message", "chat_active", "chat"
  CASCADE;
DROP EXTENSION IF EXISTS vector;
