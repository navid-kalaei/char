-- Inverse of 0021: drop the uniqueness backstop. The duplicate-row merge is a
-- one-way data migration — deleted twin rows are NOT restored (data recovery is
-- a backup restore, per docs/operations/db-migrations.md).
DROP INDEX IF EXISTS "chat_memory_entity_chat_name_key";
