-- Chat publishing: persona becomes OPTIONAL (2026-09-18). The story freezes its
-- own speaker label (`speaker_name`, the character_name posture) instead of
-- requiring a live-published persona to render the user's turns. The persona
-- pin stays, nullable, for the linked chip + the persona page's shelf.
ALTER TABLE "published_chat" ALTER COLUMN "persona_public_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "published_chat" ALTER COLUMN "persona_version_seq" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "published_chat" ADD COLUMN "speaker_name" text;--> statement-breakpoint
-- Backfill: every existing row was published under the old gate, so its pin
-- resolves to a version row whose name IS what the page rendered.
UPDATE "published_chat" c
   SET "speaker_name" = v."name"
  FROM "published_persona_version" v
 WHERE v."public_id" = c."persona_public_id" AND v."seq" = c."persona_version_seq";--> statement-breakpoint
-- Belt and braces for a row whose version vanished (never observed; the FK
-- chain forbids it) — a NOT NULL that can't be satisfied would block boot.
UPDATE "published_chat" SET "speaker_name" = 'You' WHERE "speaker_name" IS NULL;--> statement-breakpoint
ALTER TABLE "published_chat" ALTER COLUMN "speaker_name" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "published_chat" ADD CONSTRAINT "published_chat_persona_pair" CHECK ((persona_public_id IS NULL) = (persona_version_seq IS NULL));
