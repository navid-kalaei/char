-- Down for 0046_shocking_gladiator (studio slice 4: creator opt-in image
-- generation on published characters). Applied by `npm run db:rollback` inside
-- a transaction; idempotent. Dropping the column forgets which creators opted
-- in — after a re-migrate every published character reverts to the safe
-- default (not generable) until creators opt in again.
ALTER TABLE "published_character" DROP COLUMN IF EXISTS "allow_image_generation";
