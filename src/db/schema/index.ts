// Barrel for the Drizzle schema. One file per domain (see docs/archive/data-migrations/drizzle-migration.md §2).
//
// NOTE: ./auth (the Better-Auth-owned `user` table) is INTENTIONALLY NOT exported
// here. drizzle.config.ts points `schema` at this barrel, so excluding auth keeps
// `user` out of drizzle-kit's managed diff (Option B). Import it directly from
// "@/db/schema/auth" if query-layer code needs a typed handle.
export * from "./chat";
export * from "./chat-memory";
export * from "./character";
export * from "./creator";
export * from "./avatar";
export * from "./lorebook";
export * from "./persona";
export * from "./settings";
export * from "./health";
export * from "./catalog";
export * from "./account";
export * from "./secrets";
export * from "./usage";
export * from "./host-quarantine";
export * from "./catalog-cost-auto";
export * from "./analytics";
export * from "./billing";
export * from "./vector";
export * from "./chat-registries";
export * from "./prompts";
export * from "./images";
export * from "./community";
export * from "./studio";
export * from "./upload-quarantine";
export * from "./discover";
export * from "./achievements";
export * from "./moments";
export * from "./user-crypto";
export * from "./privacy-pass";
