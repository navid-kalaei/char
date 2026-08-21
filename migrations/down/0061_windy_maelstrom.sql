-- Inverse of 0061: restore the nullable column so the previous code can boot.
--
-- The DELETEs in the up-migration are NOT recoverable — they removed
-- pre-lineage legacy chats whose characters no longer existed. This restores
-- the SHAPE (a chat may again carry no lineage), not the rows.
ALTER TABLE "chat" ALTER COLUMN "lineage_id" DROP NOT NULL;
