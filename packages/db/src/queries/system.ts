import { and, desc, eq, isNotNull, ne } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client";
import { auditLog, jobRuns, users } from "../schema";
import { parseInput, UUID_REGEX } from "./cursor";

/**
 * Admin system helpers: recent/failed job runs, abuse-flagged accounts,
 * ban/unban and reviewer-role management. Every mutation locks the acting
 * admin row, writes an audit_log entry and repeats idempotently (`already`).
 * Only a non-banned stored `admin` may ban or change roles; reviewers can review
 * submissions but never touch these actions.
 */

const uuidSchema = z.string().regex(UUID_REGEX, "must be a UUID");
const validDateSchema = z
  .date()
  .refine((value) => !Number.isNaN(value.getTime()), "must be a valid Date");
const optionalReasonSchema = z.string().trim().max(500).optional();
const userRoleSchema = z.enum(["user", "reviewer", "admin"]);

export type JobRunStatus = "running" | "succeeded" | "failed";
export type AdminUserRole = z.infer<typeof userRoleSchema>;

export interface JobRunRecord {
  readonly id: string;
  readonly name: string;
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
  readonly status: JobRunStatus;
  readonly stats: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

function toJobRun(row: typeof jobRuns.$inferSelect): JobRunRecord {
  return {
    id: row.id,
    name: row.name,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    status: row.status,
    stats:
      row.stats !== null && typeof row.stats === "object" && !Array.isArray(row.stats)
        ? (row.stats as Record<string, unknown>)
        : {},
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const limitSchema = z.object({ limit: z.number().int().min(1).max(200).default(50) }).strict();
export type ListJobRunsInput = z.input<typeof limitSchema>;

/** Most recent run per job name (ordered newest first) for the system page. */
export async function listLatestJobRuns(
  db: Database,
  input: ListJobRunsInput = {},
): Promise<JobRunRecord[]> {
  const { limit } = parseInput(limitSchema, input);
  const rows = await db
    .selectDistinctOn([jobRuns.name])
    .from(jobRuns)
    .orderBy(jobRuns.name, desc(jobRuns.startedAt), desc(jobRuns.id));
  return rows
    .map(toJobRun)
    .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
    .slice(0, limit);
}

/** Most recent failed job runs (bounded) for the system page. */
export async function listFailedJobRuns(
  db: Database,
  input: ListJobRunsInput = {},
): Promise<JobRunRecord[]> {
  const { limit } = parseInput(limitSchema, input);
  const rows = await db
    .select()
    .from(jobRuns)
    .where(eq(jobRuns.status, "failed"))
    .orderBy(desc(jobRuns.startedAt), desc(jobRuns.id))
    .limit(limit);
  return rows.map(toJobRun);
}

export interface AbuseFlaggedUserRecord {
  readonly id: string;
  readonly githubId: string;
  readonly login: string;
  readonly role: AdminUserRole;
  readonly bannedAt: Date | null;
  readonly abuseFlaggedAt: Date;
  readonly abuseFlagReason: string;
}

/** Users flagged by anti-abuse, newest flag first (indexed by flag scan). */
export async function listAbuseFlaggedUsers(
  db: Database,
  input: ListJobRunsInput = {},
): Promise<AbuseFlaggedUserRecord[]> {
  const { limit } = parseInput(limitSchema, input);
  const rows = await db
    .select({
      id: users.id,
      githubId: users.githubId,
      login: users.login,
      role: users.role,
      bannedAt: users.bannedAt,
      abuseFlaggedAt: users.abuseFlaggedAt,
      abuseFlagReason: users.abuseFlagReason,
    })
    .from(users)
    .where(isNotNull(users.abuseFlaggedAt))
    .orderBy(desc(users.abuseFlaggedAt), desc(users.id))
    .limit(limit);
  const records: AbuseFlaggedUserRecord[] = [];
  for (const row of rows) {
    if (row.abuseFlaggedAt === null || row.abuseFlagReason === null) continue;
    records.push({
      id: row.id,
      githubId: row.githubId.toString(),
      login: row.login,
      role: row.role,
      bannedAt: row.bannedAt,
      abuseFlaggedAt: row.abuseFlaggedAt,
      abuseFlagReason: row.abuseFlagReason,
    });
  }
  return records;
}

// ---------------------------------------------------------------------------
// Admin authorization (stored role only; web additionally checks allow-list)
// ---------------------------------------------------------------------------

type AdminActor =
  | { readonly kind: "ok"; readonly id: string; readonly login: string }
  | { readonly kind: "actor_not_found" }
  | { readonly kind: "actor_forbidden" };

async function loadAdminActor(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  actorId: string,
): Promise<AdminActor> {
  const [actor] = await tx
    .select({ id: users.id, login: users.login, role: users.role, bannedAt: users.bannedAt })
    .from(users)
    .where(eq(users.id, actorId));
  if (actor === undefined) return { kind: "actor_not_found" };
  if (actor.bannedAt !== null || actor.role !== "admin") return { kind: "actor_forbidden" };
  return { kind: "ok", id: actor.id, login: actor.login };
}

async function insertSystemAudit(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  input: {
    readonly actorId: string;
    readonly action: string;
    readonly target: string;
    readonly meta: Record<string, unknown>;
    readonly now: Date;
  },
): Promise<void> {
  await tx.insert(auditLog).values({
    actorId: input.actorId,
    action: input.action,
    target: input.target,
    meta: input.meta,
    createdAt: input.now,
  });
}

// ---------------------------------------------------------------------------
// Ban / unban
// ---------------------------------------------------------------------------

export interface AdminUserRecord {
  readonly id: string;
  readonly githubId: string;
  readonly login: string;
  readonly role: AdminUserRole;
  readonly bannedAt: Date | null;
  readonly abuseFlaggedAt: Date | null;
  readonly abuseFlagReason: string | null;
}

const banUserSchema = z
  .object({
    actorId: uuidSchema,
    targetUserId: uuidSchema,
    reason: optionalReasonSchema,
    now: validDateSchema,
  })
  .strict();
export type BanUserInput = z.input<typeof banUserSchema>;

export type BanUserResult =
  | { readonly kind: "banned"; readonly user: AdminUserRecord }
  | { readonly kind: "already"; readonly user: AdminUserRecord }
  | { readonly kind: "actor_not_found" }
  | { readonly kind: "actor_forbidden" }
  | { readonly kind: "target_not_found" }
  | { readonly kind: "cannot_target_self" };

/** Ban a user (audit logged). Banning twice is an idempotent no-op. */
export async function banUser(db: Database, input: BanUserInput): Promise<BanUserResult> {
  const parsed = parseInput(banUserSchema, input);
  if (parsed.actorId === parsed.targetUserId) {
    return { kind: "cannot_target_self" };
  }
  return db.transaction(async (tx) => {
    const actor = await loadAdminActor(tx, parsed.actorId);
    if (actor.kind !== "ok") return { kind: actor.kind };

    const [target] = await tx
      .select()
      .from(users)
      .where(eq(users.id, parsed.targetUserId))
      .for("update");
    if (target === undefined) return { kind: "target_not_found" as const };
    const record: AdminUserRecord = {
      id: target.id,
      githubId: target.githubId.toString(),
      login: target.login,
      role: target.role,
      bannedAt: target.bannedAt,
      abuseFlaggedAt: target.abuseFlaggedAt,
      abuseFlagReason: target.abuseFlagReason,
    };
    if (target.bannedAt !== null) {
      return { kind: "already" as const, user: record };
    }

    const [updated] = await tx
      .update(users)
      .set({ bannedAt: parsed.now })
      .where(eq(users.id, target.id))
      .returning();
    if (updated === undefined) throw new Error("User ban update returned no row");

    const reason = parsed.reason?.trim() ?? "";
    await insertSystemAudit(tx, {
      actorId: actor.id,
      action: "user.banned",
      target: target.id,
      meta: {
        actorLogin: actor.login,
        targetLogin: target.login,
        reason: reason.length > 0 ? reason : null,
      },
      now: parsed.now,
    });
    return {
      kind: "banned" as const,
      user: {
        ...record,
        bannedAt: parsed.now,
      },
    };
  });
}

const unbanUserSchema = z
  .object({
    actorId: uuidSchema,
    targetUserId: uuidSchema,
    reason: optionalReasonSchema,
    now: validDateSchema,
  })
  .strict();
export type UnbanUserInput = z.input<typeof unbanUserSchema>;

export type UnbanUserResult =
  | { readonly kind: "unbanned"; readonly user: AdminUserRecord }
  | { readonly kind: "already"; readonly user: AdminUserRecord }
  | { readonly kind: "actor_not_found" }
  | { readonly kind: "actor_forbidden" }
  | { readonly kind: "target_not_found" };

/** Clear a user's ban (audit logged). Unbanning an unbanned user is a no-op. */
export async function unbanUser(db: Database, input: UnbanUserInput): Promise<UnbanUserResult> {
  const parsed = parseInput(unbanUserSchema, input);
  return db.transaction(async (tx) => {
    const actor = await loadAdminActor(tx, parsed.actorId);
    if (actor.kind !== "ok") return { kind: actor.kind };

    const [target] = await tx
      .select()
      .from(users)
      .where(eq(users.id, parsed.targetUserId))
      .for("update");
    if (target === undefined) return { kind: "target_not_found" as const };
    const record: AdminUserRecord = {
      id: target.id,
      githubId: target.githubId.toString(),
      login: target.login,
      role: target.role,
      bannedAt: target.bannedAt,
      abuseFlaggedAt: target.abuseFlaggedAt,
      abuseFlagReason: target.abuseFlagReason,
    };
    if (target.bannedAt === null) {
      return { kind: "already" as const, user: record };
    }

    const [updated] = await tx
      .update(users)
      .set({ bannedAt: null })
      .where(eq(users.id, target.id))
      .returning();
    if (updated === undefined) throw new Error("User unban update returned no row");

    const reason = parsed.reason?.trim() ?? "";
    await insertSystemAudit(tx, {
      actorId: actor.id,
      action: "user.unbanned",
      target: target.id,
      meta: {
        actorLogin: actor.login,
        targetLogin: target.login,
        reason: reason.length > 0 ? reason : null,
      },
      now: parsed.now,
    });
    return {
      kind: "unbanned" as const,
      user: { ...record, bannedAt: null },
    };
  });
}

// ---------------------------------------------------------------------------
// User lookup for role management
// ---------------------------------------------------------------------------

const findUserByLoginSchema = z.object({ login: z.string().trim().min(1).max(100) }).strict();
export type FindUserByLoginInput = z.input<typeof findUserByLoginSchema>;

/** Case-insensitive login lookup for the admin system role form. */
export async function findUserByLogin(
  db: Database,
  input: FindUserByLoginInput,
): Promise<AdminUserRecord | null> {
  const parsed = parseInput(findUserByLoginSchema, input);
  const [target] = await db.select().from(users).where(eq(users.login, parsed.login)).limit(1);
  if (target === undefined) return null;
  return {
    id: target.id,
    githubId: target.githubId.toString(),
    login: target.login,
    role: target.role,
    bannedAt: target.bannedAt,
    abuseFlaggedAt: target.abuseFlaggedAt,
    abuseFlagReason: target.abuseFlagReason,
  };
}

// ---------------------------------------------------------------------------
// Role management (admin only)
// ---------------------------------------------------------------------------

const setUserRoleSchema = z
  .object({
    actorId: uuidSchema,
    targetUserId: uuidSchema,
    role: userRoleSchema,
    now: validDateSchema,
  })
  .strict();
export type SetUserRoleInput = z.input<typeof setUserRoleSchema>;

export type SetUserRoleResult =
  | {
      readonly kind: "updated";
      readonly user: AdminUserRecord;
      readonly previousRole: AdminUserRole;
    }
  | { readonly kind: "already"; readonly user: AdminUserRecord }
  | { readonly kind: "actor_not_found" }
  | { readonly kind: "actor_forbidden" }
  | { readonly kind: "target_not_found" }
  | { readonly kind: "cannot_modify_self" };

/** Promote a user to reviewer (or admin) or return them to `user`. Audit logged. */
export async function setUserRole(
  db: Database,
  input: SetUserRoleInput,
): Promise<SetUserRoleResult> {
  const parsed = parseInput(setUserRoleSchema, input);
  if (parsed.actorId === parsed.targetUserId) {
    return { kind: "cannot_modify_self" };
  }
  return db.transaction(async (tx) => {
    const actor = await loadAdminActor(tx, parsed.actorId);
    if (actor.kind !== "ok") return { kind: actor.kind };

    const [target] = await tx
      .select()
      .from(users)
      .where(eq(users.id, parsed.targetUserId))
      .for("update");
    if (target === undefined) return { kind: "target_not_found" as const };
    const record: AdminUserRecord = {
      id: target.id,
      githubId: target.githubId.toString(),
      login: target.login,
      role: target.role,
      bannedAt: target.bannedAt,
      abuseFlaggedAt: target.abuseFlaggedAt,
      abuseFlagReason: target.abuseFlagReason,
    };
    if (target.role === parsed.role) {
      return { kind: "already" as const, user: record };
    }

    const [updated] = await tx
      .update(users)
      .set({ role: parsed.role })
      .where(and(eq(users.id, target.id), ne(users.role, parsed.role)))
      .returning();
    if (updated === undefined) {
      return { kind: "already" as const, user: record };
    }

    await insertSystemAudit(tx, {
      actorId: actor.id,
      action: "user.role_changed",
      target: target.id,
      meta: {
        actorLogin: actor.login,
        targetLogin: target.login,
        previousRole: target.role,
        role: parsed.role,
      },
      now: parsed.now,
    });
    return {
      kind: "updated" as const,
      user: { ...record, role: parsed.role },
      previousRole: target.role,
    };
  });
}
