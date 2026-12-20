import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { decorationKindEnum, decorationRarityEnum } from "./enums";
import { users } from "./users";

const timestamptz = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "date" }).notNull().defaultNow();

export const decorations = pgTable(
  "decorations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    key: text("key").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    rarity: decorationRarityEnum("rarity").notNull(),
    kind: decorationKindEnum("kind").notNull().default("badge"),
    assetRef: text("asset_ref").notNull(),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [uniqueIndex("decorations_key_key").on(table.key)],
);

export const userDecorations = pgTable(
  "user_decorations",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    decorationId: uuid("decoration_id")
      .notNull()
      .references(() => decorations.id, { onDelete: "cascade" }),
    awardedAt: timestamptz("awarded_at"),
    createdAt: timestamptz("created_at"),
  },
  (table) => [
    primaryKey({
      name: "user_decorations_pkey",
      columns: [table.userId, table.decorationId],
    }),
    index("user_decorations_decoration_id_idx").on(table.decorationId),
  ],
);

/**
 * Equipped profile frame (at most one). Ownership is checked inside the
 * transaction before writing; the FK guarantees the decoration row exists.
 */
export const userEquippedFrames = pgTable(
  "user_equipped_frames",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    decorationId: uuid("decoration_id")
      .notNull()
      .references(() => decorations.id, { onDelete: "cascade" }),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [index("user_equipped_frames_decoration_id_idx").on(table.decorationId)],
);

/**
 * Equipped profile badges (up to three slots). The composite FK to
 * user_decorations prevents equipping a decoration the user does not own.
 */
export const userEquippedBadges = pgTable(
  "user_equipped_badges",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    slot: smallint("slot").notNull(),
    decorationId: uuid("decoration_id").notNull(),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [
    primaryKey({ name: "user_equipped_badges_pkey", columns: [table.userId, table.slot] }),
    uniqueIndex("user_equipped_badges_user_decoration_key").on(table.userId, table.decorationId),
    index("user_equipped_badges_decoration_id_idx").on(table.decorationId),
    foreignKey({
      name: "user_equipped_badges_owned_fk",
      columns: [table.userId, table.decorationId],
      foreignColumns: [userDecorations.userId, userDecorations.decorationId],
    }).onDelete("cascade"),
    check("user_equipped_badges_slot_check", sql`${table.slot} >= 1 AND ${table.slot} <= 3`),
  ],
);
