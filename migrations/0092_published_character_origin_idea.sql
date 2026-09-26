-- Publishing a character publishes the idea it was built under (2026-09-26).
-- A COPY of creator_idea.text at publish time, never a join: the publication
-- outlives the publisher's account, and the idea is verbatim + permanent. No
-- backfill — earlier publishers were never told the sentence would go public;
-- their next republish copies it.
ALTER TABLE "published_character" ADD COLUMN "origin_idea_text" text;