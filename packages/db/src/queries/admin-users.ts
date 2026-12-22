import { and, desc, eq, ilike, inArray, lt, or, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client";
import { accounts, auditLog, sessions, users } from "../schema";
import { decodeCursor, encodeCursor, InvalidCursorError, parseInput, UUID_REGEX } from "./cursor";
import type { AdminUserRecord, AdminUserRole } from "./system";

/**
 * Admin user directory and session revocation.
 *
 * Reads select only safe account metadata: `sessions.session_token` is never
 * selected or returned, and stored OAuth tokens do not exist in the schema.
 * Revoking sessions locks the acting admin row, rejects self-revocation,
 * deletes only the target's session rows, writes one audit entry for real
 * changes and repeats idempotently (`already`) when none remain.
 */

const uuidSchema = z.string().regex(UUID_REGEX, "must be a UUID");
const validDateSchema = z
  .date()
  .refine((value) => !Number.isNaN(value.getTime()), "must be a valid Date");
const optionalReasonSchema = z.string().trim().max(500).optional();

export type AdminUserStatus = "active" | "banned" | "deleted";

export interface AdminUserSummary {
  readonly id: string;
  readonly githubId: string;
  readonly login: string;
  readonly role: AdminUserRole;
  readonly status: AdminUserStatus;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly bannedAt: Date | null;
  readonly deletedAt: Date | null;
  readonly abuseFlaggedAt: Date | null;
  readonly abuseFlagReason: string | null;
  readonly activeSessionCount: number;
  readonly latestSessionExpiresAt: Date | null;
}

export interface AdminAccountSummary {
  readonly provider: string;
  readonly providerAccountId: string;
  readonly type: string;
  readonly scope: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface AdminSessionSummary {
  readonly createdAt: Date;
  readonly expires: Date;
  readonly updatedAt: Date;
}

export interface AdminUserDetail
  extends Omit<AdminUserSummary, "activeSessionCount" | "latestSessionExpiresAt"> {
  readonly activeSessionCount: number;
  readonly latestSessionExpiresAt: Date | null;
  readonly totalSessionCount: number;
  readonly accounts: readonly AdminAccountSummary[];
  readonly sessions: readonly AdminSessionSummary[];
}

function statusFor(row: {
  readonly bannedAt: Date | null;
  readonly deletedAt: Date | null;
}): AdminUserStatus {
  if (row.deletedAt !== null) return "deleted";
  if (row.bannedAt !== null) return "banned";
  return "active";
}

function toDateOrNull(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "string") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

const listAdminUsersSchema = z
  .object({
    q: z.string().trim().max(100).optional(),
    cursor: z.string().trim().min(1).optional(),
    limit: z.number().int().min(1).max(100).default(24),
  })
  .strict();
export type ListAdminUsersInput = z.input<typeof listAdminUsersSchema>;

const adminUsersCursorSchema = z.object({
  c: z.string().refine((value) => !Number.isNaN(Date.parse(value)), "invalid date"),
  i: uuidSchema,
});

/**
 * Keyset page of member accounts, newest first (created_at DESC, id DESC),
 * with optional case-insensitive login search. Session counts are aggregated
 * without reading session tokens.
 */
export async function listAdminUsers(
  db: Database,
  input: ListAdminUsersInput = {},
): Promise<{
  readonly items: readonly AdminUserSummary[];
  readonly nextCursor: string | null;
}> {
  const parsed = parseInput(listAdminUsersSchema, input);
  const conditions: SQL[] = [];
  const query = parsed.q?.trim();
  if (query !== undefined && query.length > 0) {
    conditions.push(ilike(users.login, `%${escapeLike(query)}%`) ?? sql`false`);
  }
  if (parsed.cursor !== undefined) {
    const cursor = decodeCursor(parsed.cursor, adminUsersCursorSchema);
    const createdAt = new Date(cursor.c);
    if (Number.isNaN(createdAt.getTime())) throw new InvalidCursorError("Invalid cursor date");
    conditions.push(
      or(
        lt(users.createdAt, createdAt),
        and(eq(users.createdAt, createdAt), lt(users.id, cursor.i)),
      ) ?? sql`false`,
    );
  }

  const rows = await db
    .select({
      id: users.id,
      githubId: users.githubId,
      login: users.login,
      role: users.role,
      createdAt: users.createdAt,
      updatedAt: users.updatedAt,
      bannedAt: users.bannedAt,
      deletedAt: users.deletedAt,
      abuseFlaggedAt: users.abuseFlaggedAt,
      abuseFlagReason: users.abuseFlagReason,
    })
    .from(users)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(users.createdAt), desc(users.id))
    .limit(parsed.limit + 1);

  const hasMore = rows.length > parsed.limit;
  const pageRows = hasMore ? rows.slice(0, parsed.limit) : rows;
  const ids = pageRows.map((row) => row.id);
  const sessionStats = new Map<
    string,
    { readonly activeCount: number; readonly latestExpiresAt: Date | null }
  >();
  if (ids.length > 0) {
    const stats = await db
      .select({
        userId: sessions.userId,
        activeCount: sql<number>`(count(*) filter (where ${sessions.expires} > now()))::int`,
        latestExpiresAt: sql<Date | null>`max(${sessions.expires}) filter (where ${sessions.expires} > now())`,
      })
      .from(sessions)
      .where(inArray(sessions.userId, ids))
      .groupBy(sessions.userId);
    for (const stat of stats) {
      sessionStats.set(stat.userId, {
        activeCount: Number.isFinite(stat.activeCount)
          ? Math.max(0, Math.trunc(stat.activeCount))
          : 0,
        latestExpiresAt: toDateOrNull(stat.latestExpiresAt),
      });
    }
  }

  const items: AdminUserSummary[] = pageRows.map((row) => {
    const stat = sessionStats.get(row.id);
    return {
      id: row.id,
      githubId: row.githubId.toString(),
      login: row.login,
      role: row.role,
      status: statusFor(row),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      bannedAt: row.bannedAt,
      deletedAt: row.deletedAt,
      abuseFlaggedAt: row.abuseFlaggedAt,
      abuseFlagReason: row.abuseFlagReason,
      activeSessionCount: stat?.activeCount ?? 0,
      latestSessionExpiresAt: stat?.latestExpiresAt ?? null,
    };
  });
  const last = pageRows[pageRows.length - 1];
  return {
    items,
    nextCursor:
      hasMore && last !== undefined
        ? encodeCursor({ c: last.createdAt.toISOString(), i: last.id })
        : null,
  };
}

const getAdminUserDetailSchema = z.object({ userId: uuidSchema }).strict();
export type GetAdminUserDetailInput = z.input<typeof getAdminUserDetailSchema>;

const DETAIL_SESSION_LIMIT = 100;

/**
 * One member's non-secret account details: profile status, linked provider
 * metadata and session timestamps (no session tokens, no email address).
 */
export async function getAdminUserDetail(
  db: Database,
  input: GetAdminUserDetailInput,
): Promise<AdminUserDetail | null> {
  const { userId } = parseInput(getAdminUserDetailSchema, input);
  const [row] = await db
    .select({
      id: users.id,
      githubId: users.githubId,
      login: users.login,
      role: users.role,
      createdAt: users.createdAt,
      updatedAt: users.updatedAt,
      bannedAt: users.bannedAt,
      deletedAt: users.deletedAt,
      abuseFlaggedAt: users.abuseFlaggedAt,
      abuseFlagReason: users.abuseFlagReason,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (row === undefined) return null;

  const [accountRows, sessionRows, sessionCounts] = await Promise.all([
    db
      .select({
        provider: accounts.provider,
        providerAccountId: accounts.providerAccountId,
        type: accounts.type,
        scope: accounts.scope,
        createdAt: accounts.createdAt,
        updatedAt: accounts.updatedAt,
      })
      .from(accounts)
      .where(eq(accounts.userId, row.id))
      .orderBy(desc(accounts.createdAt)),
    db
      .select({
        createdAt: sessions.createdAt,
        expires: sessions.expires,
        updatedAt: sessions.updatedAt,
      })
      .from(sessions)
      .where(eq(sessions.userId, row.id))
      .orderBy(desc(sessions.expires), desc(sessions.createdAt))
      .limit(DETAIL_SESSION_LIMIT),
    db
      .select({
        activeCount: sql<number>`(count(*) filter (where ${sessions.expires} > now()))::int`,
        totalCount: sql<number>`count(*)::int`,
        latestExpiresAt: sql<Date | null>`max(${sessions.expires}) filter (where ${sessions.expires} > now())`,
      })
      .from(sessions)
      .where(eq(sessions.userId, row.id)),
  ]);
  const counts = sessionCounts[0];
  const activeSessionCount =
    counts !== undefined && Number.isFinite(counts.activeCount)
      ? Math.max(0, Math.trunc(counts.activeCount))
      : 0;
  const totalSessionCount =
    counts !== undefined && Number.isFinite(counts.totalCount)
      ? Math.max(0, Math.trunc(counts.totalCount))
      : 0;

  return {
    id: row.id,
    githubId: row.githubId.toString(),
    login: row.login,
    role: row.role,
    status: statusFor(row),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    bannedAt: row.bannedAt,
    deletedAt: row.deletedAt,
    abuseFlaggedAt: row.abuseFlaggedAt,
    abuseFlagReason: row.abuseFlagReason,
    activeSessionCount,
    latestSessionExpiresAt: toDateOrNull(counts?.latestExpiresAt ?? null),
    totalSessionCount,
    accounts: accountRows.map((account) => ({
      provider: account.provider,
      providerAccountId: account.providerAccountId,
      type: account.type,
      scope: account.scope,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
    })),
    sessions: sessionRows.map((session) => ({
      createdAt: session.createdAt,
      expires: session.expires,
      updatedAt: session.updatedAt,
    })),
  };
}

const revokeUserSessionsSchema = z
  .object({
    actorId: uuidSchema,
    targetUserId: uuidSchema,
    reason: optionalReasonSchema,
    now: validDateSchema,
  })
  .strict();
export type RevokeUserSessionsInput = z.input<typeof revokeUserSessionsSchema>;

export type RevokeUserSessionsResult =
  | {
      readonly kind: "revoked";
      readonly revokedCount: number;
      readonly user: AdminUserRecord;
    }
  | {
      readonly kind: "already";
      readonly revokedCount: 0;
      readonly user: AdminUserRecord;
    }
  | { readonly kind: "actor_not_found" }
  | { readonly kind: "actor_forbidden" }
  | { readonly kind: "target_not_found" }
  | { readonly kind: "cannot_revoke_self" };

/**
 * Delete every database session row for one member (admin only, audit logged).
 * Rejects self-revocation, leaves other users untouched, returns `already` when
 * the target has no session rows and never exposes session tokens.
 */
export async function revokeUserSessions(
  db: Database,
  input: RevokeUserSessionsInput,
): Promise<RevokeUserSessionsResult> {
  const parsed = parseInput(revokeUserSessionsSchema, input);
  if (parsed.actorId === parsed.targetUserId) {
    return { kind: "cannot_revoke_self" };
  }
  return db.transaction(async (tx) => {
    const [actor] = await tx
      .select({
        id: users.id,
        login: users.login,
        role: users.role,
        bannedAt: users.bannedAt,
        deletedAt: users.deletedAt,
      })
      .from(users)
      .where(eq(users.id, parsed.actorId));
    if (actor === undefined) return { kind: "actor_not_found" as const };
    if (actor.bannedAt !== null || actor.deletedAt !== null || actor.role !== "admin") {
      return { kind: "actor_forbidden" as const };
    }

    const [target] = await tx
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

    const deleted = await tx
      .delete(sessions)
      .where(eq(sessions.userId, target.id))
      .returning({ userId: sessions.userId });
    if (deleted.length === 0) {
      return { kind: "already" as const, revokedCount: 0, user: record };
    }

    const reason = parsed.reason?.trim() ?? "";
    await tx.insert(auditLog).values({
      actorId: actor.id,
      action: "user.sessions_revoked",
      target: target.id,
      meta: {
        actorLogin: actor.login,
        targetLogin: target.login,
        revokedCount: deleted.length,
        reason: reason.length > 0 ? reason : null,
      },
      createdAt: parsed.now,
    });

    return { kind: "revoked" as const, revokedCount: deleted.length, user: record };
  });
}
