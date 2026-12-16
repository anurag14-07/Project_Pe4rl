import {
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { decorationRarityEnum } from "./enums";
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
