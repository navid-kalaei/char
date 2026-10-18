DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM character_avatar) THEN
    RAISE EXCEPTION 'character_avatar still has rows — run `npm run avatars:migrate -- --verify` then `-- --prune --i-have-a-backup` on this environment first (deployment.md §Avatars)';
  END IF;
END $$;
--> statement-breakpoint
DROP TABLE character_avatar;
