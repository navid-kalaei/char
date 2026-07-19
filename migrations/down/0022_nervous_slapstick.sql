-- Inverse of 0022: drop the pending trace-erasure queue. Any outstanding R15b
-- erasure obligations recorded in it are LOST — after a rollback the derived
-- platform copy is again only cleaned by the age-based prune (RAW_BODY_RETENTION_DAYS).
DROP TABLE IF EXISTS "pending_trace_erasure";
