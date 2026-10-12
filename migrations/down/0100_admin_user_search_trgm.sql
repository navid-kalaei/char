-- pg_trgm stays installed: other objects may come to depend on it, and an
-- unused extension costs nothing.
DROP INDEX IF EXISTS "user_admin_search_trgm";
