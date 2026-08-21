import { pgTable, index, text, boolean, integer, bigint, timestamp } from "drizzle-orm/pg-core";

// TYPE MIRROR ONLY — the `user` table is Better-Auth-owned (Decision 1, Option B)
// and EXCLUDED from drizzle-kit's diff via `tablesFilter: ["!user", …]` in
// drizzle.config.ts. Declaring it here gives the Drizzle query builder a typed
// handle; it does NOT make Drizzle manage the table's DDL.
//
// Columns split by owner:
//   • id … gender  — Better Auth (base + `additionalFields` birthdate/gender),
//     created/altered by `@better-auth/cli migrate`.
//   • lastActiveAt … tokensReceived — app stat columns, created by migration
//     0001_user_stat_columns.sql (NOT by Better Auth). Kept in sync by hand.
//
// account / verification / rateLimit are also Better-Auth-owned and filtered
// out; not modelled here (nothing reads them via db). `session` IS modelled
// below because the admin views read it — same type-mirror treatment as `user`.

export const user = pgTable(
  "user",
  {
    id: text().primaryKey().notNull(),
    name: text().notNull(),
    email: text().notNull(),
    emailVerified: boolean("emailVerified").notNull(),
    image: text(),
    createdAt: timestamp("createdAt", { withTimezone: true, mode: "string" }).notNull(),
    updatedAt: timestamp("updatedAt", { withTimezone: true, mode: "string" }).notNull(),
    role: text(),
    banned: boolean(),
    banReason: text("banReason"),
    banExpires: timestamp("banExpires", { withTimezone: true, mode: "string" }),
    birthdate: text(),
    gender: text(),
    // Added by the two-factor plugin (created via `@better-auth/cli migrate`).
    twoFactorEnabled: boolean("twoFactorEnabled"),
    // ── humane user ref (migration 0059) ──
    // The short id every admin URL carries — page (`/admin/users/[id]`) and API
    // (`/api/admin/users/[id]/billing`) alike, so the two never disagree. Added
    // by a hand-written Drizzle migration for the same reason as the stat
    // columns and `handle` below: `user` is Better-Auth-owned and excluded from
    // drizzle-kit's diff, so `generate` never emits it. NOT NULL with a unique
    // index; minted at signup by the databaseHooks in lib/auth/auth.ts.
    shortId: text("short_id").notNull(),
    // ── app stat columns (migration 0001) ──
    lastActiveAt: timestamp("lastActiveAt", { withTimezone: true, mode: "string" }),
    chatCount: integer("chatCount").default(0).notNull(),
    messageCount: integer("messageCount").default(0).notNull(),
    tokensSent: bigint("tokensSent", { mode: "number" }).default(0).notNull(),
    tokensReceived: bigint("tokensReceived", { mode: "number" }).default(0).notNull(),
    // ── community identity (migration 0024) ──
    // The permanent @handle: NULL until claimed. Written by exactly ONE place —
    // claimHandle() in src/lib/community/handles.ts, whose UPDATE carries
    // `WHERE handle IS NULL` — and readable off session.user because it is
    // declared as an `input: false` additionalField in auth.ts. Uniqueness is a
    // PARTIAL UNIQUE index on lower(handle) WHERE handle IS NOT NULL (declared in
    // the migration, not here: Drizzle can't express a functional index in the
    // table builder). Query it via `lower(handle)` — see lib/community/handles.ts.
    handle: text(),
    // Dormant until slice 3 (bio UI ships with the report plumbing).
    bio: text(),
    bioLink: text("bio_link"),
    // ── community profile avatar (migration 0028, §10.2 pick-only) ──
    // Content hash of a generated image the user PICKED as their public profile
    // avatar. A pointer, not a copy: reads re-verify a non-refused
    // `generated_image` row with this hash still belongs to the user (that keeps
    // provenance authoritative and makes image deletion a clean fallback to the
    // initials avatar). Written only by setProfileAvatar() in
    // src/lib/community/profiles.ts. Partial index in the migration.
    avatarImageHash: text("avatar_image_hash"),
  },
  (table) => [
    index("user_lastActiveAt_idx").on(table.lastActiveAt),
    index("user_chatCount_idx").on(table.chatCount),
    index("user_messageCount_idx").on(table.messageCount),
  ],
);

// TYPE MIRROR ONLY — Better-Auth-owned, excluded from drizzle-kit's diff (like
// `user`). Modelled so the admin session views use the type-checked query
// builder. Columns are Better Auth's defaults (camelCase, quoted in SQL).
export const session = pgTable("session", {
  id: text().primaryKey().notNull(),
  expiresAt: timestamp("expiresAt", { withTimezone: true, mode: "string" }).notNull(),
  token: text().notNull(),
  createdAt: timestamp("createdAt", { withTimezone: true, mode: "string" }).notNull(),
  updatedAt: timestamp("updatedAt", { withTimezone: true, mode: "string" }).notNull(),
  ipAddress: text("ipAddress"),
  userAgent: text("userAgent"),
  userId: text("userId").notNull(),
});

// TYPE MIRROR ONLY — created by the two-factor plugin via `@better-auth/cli
// migrate`, excluded from drizzle-kit's diff like the other Better-Auth tables.
// `secret` and `backupCodes` are stored encrypted at rest (BETTER_AUTH_SECRET);
// the plugin reads/writes this — app code generally shouldn't touch it directly.
/** @public — framework-owned table mirror; kept for schema-surface parity. */
export const twoFactor = pgTable("twoFactor", {
  id: text().primaryKey().notNull(),
  userId: text("userId").notNull(),
  secret: text().notNull(),
  backupCodes: text("backupCodes").notNull(),
});
