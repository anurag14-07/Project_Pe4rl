import type { SubmissionGateResult } from "@osquest/core";
import { sql } from "drizzle-orm";
import {
  boolean,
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
import { difficultyEnum, submissionCheckStateEnum, submissionStatusEnum } from "./enums";
import { citext } from "./types";
import { users } from "./users";

const timestamptz = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "date" }).notNull().defaultNow();

export const submissions = pgTable(
  "submissions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    submittedBy: uuid("submitted_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    repoUrl: text("repo_url").notNull(),
    owner: citext("owner").notNull(),
    name: citext("name").notNull(),
    pitch: text("pitch").notNull(),
    submitterIsOwner: boolean("submitter_is_owner"),
    /** Whether the submitter ticked "I am a maintainer" (no token is available to verify). */
    submitterDeclaredMaintainer: boolean("submitter_declared_maintainer").notNull().default(false),
    status: submissionStatusEnum("status").notNull().default("pending"),
    /** Worker-side fact fetch progress; approval requires `checked`. */
    checkState: submissionCheckStateEnum("check_state").notNull().default("queued"),
    /** Normalized snapshot fetched once by the worker (submissionRepoFactsSchema shape). */
    facts: jsonb("facts").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    gates: jsonb("gates").$type<SubmissionGateResult[]>().notNull().default(sql`'[]'::jsonb`),
    /** Display name for the project (My repo flow); null only on legacy submissions. */
    projectName: text("project_name"),
    /** "What do you want from MUGEN?" answer; null only on legacy submissions. */
    wantedSupport: text("wanted_support"),
    /** Last curator decision message sent to the submitter in-app. */
    decisionMessage: text("decision_message"),
    checkedAt: timestamp("checked_at", { withTimezone: true, mode: "date" }),
    checkError: text("check_error"),
    rejectReason: text("reject_reason"),
    reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamptz("created_at"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true, mode: "date" }),
    updatedAt: timestamptz("updated_at"),
    /** Editable by the curator before approval and copied to repos.summary on approve. */
    curatedSummary: text("curated_summary"),
    /** Optional curator difficulty tweak applied to the first issues on sync. */
    difficultyHint: difficultyEnum("difficulty_hint"),
    difficultyHintIssueCount: integer("difficulty_hint_issue_count"),
  },
  (table) => [
    uniqueIndex("submissions_pending_repo_url_key")
      .on(sql`lower(${table.repoUrl})`)
      .where(sql`${table.status} = 'pending'`),
    index("submissions_status_created_at_idx").on(table.status, table.createdAt),
    index("submissions_submitted_by_created_at_idx").on(
      table.submittedBy,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    index("submissions_check_queued_idx")
      .on(table.createdAt, table.id)
      .where(sql`${table.checkState} = 'queued'`),
    check(
      "submissions_reviewed_pair_check",
      sql`${table.reviewedBy} IS NULL OR ${table.reviewedAt} IS NOT NULL`,
    ),
    check(
      "submissions_reject_reason_check",
      sql`${table.rejectReason} IS NULL OR ${table.status} IN ('rejected', 'auto_rejected')`,
    ),
    check(
      "submissions_pending_check",
      sql`${table.status} <> 'pending' OR (${table.reviewedAt} IS NULL AND ${table.reviewedBy} IS NULL AND ${table.rejectReason} IS NULL)`,
    ),
    check("submissions_facts_object_check", sql`jsonb_typeof(${table.facts}) = 'object'`),
    check("submissions_gates_array_check", sql`jsonb_typeof(${table.gates}) = 'array'`),
    check(
      "submissions_difficulty_hint_count_check",
      sql`${table.difficultyHintIssueCount} IS NULL OR ${table.difficultyHintIssueCount} > 0`,
    ),
    check(
      "submissions_project_name_check",
      sql`${table.projectName} IS NULL OR length(btrim(${table.projectName})) > 0`,
    ),
    check(
      "submissions_wanted_support_check",
      sql`${table.wantedSupport} IS NULL OR length(btrim(${table.wantedSupport})) > 0`,
    ),
    check(
      "submissions_decision_message_check",
      sql`${table.decisionMessage} IS NULL OR length(btrim(${table.decisionMessage})) > 0`,
    ),
  ],
);
