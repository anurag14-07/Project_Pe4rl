import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { issueRatingStateEnum, issueStateEnum, ratingSourceEnum } from "./enums";
import { repos } from "./repos";
import { citext } from "./types";

const timestamptz = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "date" }).notNull().defaultNow();

export const issues = pgTable(
  "issues",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    githubId: bigint("github_id", { mode: "bigint" }).notNull(),
    nodeId: text("node_id").notNull(),
    repoId: uuid("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    bodyExcerpt: text("body_excerpt"),
    mentionedFilesCount: integer("mentioned_files_count"),
    state: issueStateEnum("state").notNull(),
    labels: text("labels").array().notNull().default(sql`'{}'::text[]`),
    commentsCount: integer("comments_count").notNull().default(0),
    authorLogin: citext("author_login"),
    githubCreatedAt: timestamp("github_created_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    githubUpdatedAt: timestamp("github_updated_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    rating: integer("rating").notNull(),
    ratingSource: ratingSourceEnum("rating_source").notNull().default("heuristic"),
    /**
     * Publication/claim readiness of the rating. Public pages and claims only
     * expose `rated` issues, plus `pending`/`rating_failed` after the 24h
     * provisional grace; `manual_review` is never public or claimable.
     * Defaults to `rated` so legacy/seed rows stay public unchanged.
     */
    ratingState: issueRatingStateEnum("rating_state").notNull().default("rated"),
    ratingReasons: jsonb("rating_reasons").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    ratingModel: text("rating_model"),
    ratingPromptVersion: text("rating_prompt_version"),
    ratingInputHash: text("rating_input_hash"),
    points: integer("points").notNull(),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [
    uniqueIndex("issues_github_id_key").on(table.githubId),
    uniqueIndex("issues_node_id_key").on(table.nodeId),
    uniqueIndex("issues_repo_id_number_key").on(table.repoId, table.number),
    index("issues_repo_state_idx").on(table.repoId, table.state),
    index("issues_state_rating_idx").on(table.state, table.rating),
    index("issues_state_rating_id_idx").on(table.state, table.rating, table.id),
    index("issues_rating_state_idx").on(table.ratingState, table.repoId),
    index("issues_labels_gin_idx").using("gin", table.labels),
    index("issues_github_updated_at_idx").on(table.githubUpdatedAt.desc(), table.id.desc()),
    check("issues_number_check", sql`${table.number} > 0`),
    check("issues_comments_count_check", sql`${table.commentsCount} >= 0`),
    check(
      "issues_mentioned_files_count_check",
      sql`${table.mentionedFilesCount} IS NULL OR ${table.mentionedFilesCount} >= 0`,
    ),
    check("issues_points_check", sql`${table.points} >= 0`),
    check(
      "issues_rating_range_check",
      sql`${table.rating} >= 500 AND ${table.rating} <= 2500 AND ${table.rating} % 10 = 0`,
    ),
    check("issues_points_rating_check", sql`${table.points} = ${table.rating} / 10`),
    check("issues_rating_reasons_array_check", sql`jsonb_typeof(${table.ratingReasons}) = 'array'`),
    check(
      "issues_rating_ai_metadata_check",
      sql`(${table.ratingModel} IS NULL AND ${table.ratingPromptVersion} IS NULL AND ${table.ratingInputHash} IS NULL) OR (${table.ratingModel} IS NOT NULL AND ${table.ratingPromptVersion} IS NOT NULL AND ${table.ratingInputHash} IS NOT NULL AND length(${table.ratingInputHash}) > 0)`,
    ),
  ],
);
