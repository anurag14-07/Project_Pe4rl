import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { maintainerSourceEnum, repoStatusEnum } from "./enums";
import { citext, tsvector } from "./types";

const timestamptz = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "date" }).notNull().defaultNow();

export const repos = pgTable(
  "repos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    githubId: bigint("github_id", { mode: "bigint" }).notNull(),
    nodeId: text("node_id").notNull(),
    owner: citext("owner").notNull(),
    name: citext("name").notNull(),
    fullName: citext("full_name").notNull(),
    description: text("description"),
    summary: text("summary"),
    primaryLanguage: text("primary_language"),
    topics: text("topics").array().notNull().default(sql`'{}'::text[]`),
    licenseSpdx: text("license_spdx"),
    stars: integer("stars").notNull().default(0),
    forks: integer("forks").notNull().default(0),
    openIssuesCount: integer("open_issues_count").notNull().default(0),
    pushedAt: timestamp("pushed_at", { withTimezone: true, mode: "date" }),
    githubCreatedAt: timestamp("github_created_at", { withTimezone: true, mode: "date" }),
    defaultBranch: text("default_branch").notNull().default("main"),
    isArchived: boolean("is_archived").notNull().default(false),
    isFork: boolean("is_fork").notNull().default(false),
    status: repoStatusEnum("status").notNull().default("hidden"),
    listedAt: timestamp("listed_at", { withTimezone: true, mode: "date" }),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true, mode: "date" }),
    syncEtag: text("sync_etag"),
    trendingScore: numeric("trending_score", { precision: 14, scale: 4 }).notNull().default("0"),
    searchVector: tsvector("search_vector").generatedAlwaysAs(
      sql`setweight(to_tsvector('english', coalesce(name::text, '')), 'A') ||
          setweight(to_tsvector('english', coalesce(description, '')), 'B') ||
          setweight(to_tsvector('english', coalesce(summary, '')), 'C')`,
    ),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [
    uniqueIndex("repos_github_id_key").on(table.githubId),
    uniqueIndex("repos_node_id_key").on(table.nodeId),
    uniqueIndex("repos_full_name_key").on(table.fullName),
    index("repos_status_trending_idx").on(
      table.status,
      table.trendingScore.desc(),
      table.id.desc(),
    ),
    index("repos_primary_language_idx").on(table.primaryLanguage),
    index("repos_topics_gin_idx").using("gin", table.topics),
    index("repos_search_vector_gin_idx").using("gin", table.searchVector),
    check("repos_stars_check", sql`${table.stars} >= 0`),
    check("repos_forks_check", sql`${table.forks} >= 0`),
    check("repos_open_issues_count_check", sql`${table.openIssuesCount} >= 0`),
    check(
      "repos_listed_at_check",
      sql`${table.status} <> 'listed' OR ${table.listedAt} IS NOT NULL`,
    ),
  ],
);

export const repoMaintainers = pgTable(
  "repo_maintainers",
  {
    repoId: uuid("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    githubLogin: citext("github_login").notNull(),
    source: maintainerSourceEnum("source").notNull(),
    rank: integer("rank").notNull(),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [
    primaryKey({
      name: "repo_maintainers_pkey",
      columns: [table.repoId, table.githubLogin, table.source],
    }),
    check("repo_maintainers_rank_check", sql`${table.rank} >= 0`),
  ],
);

export const repoSnapshots = pgTable(
  "repo_snapshots",
  {
    repoId: uuid("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    stars: integer("stars").notNull(),
    forks: integer("forks").notNull(),
    openIssues: integer("open_issues").notNull(),
    createdAt: timestamptz("created_at"),
    updatedAt: timestamptz("updated_at"),
  },
  (table) => [
    primaryKey({
      name: "repo_snapshots_pkey",
      columns: [table.repoId, table.day],
    }),
    check("repo_snapshots_stars_check", sql`${table.stars} >= 0`),
    check("repo_snapshots_forks_check", sql`${table.forks} >= 0`),
    check("repo_snapshots_open_issues_check", sql`${table.openIssues} >= 0`),
  ],
);
