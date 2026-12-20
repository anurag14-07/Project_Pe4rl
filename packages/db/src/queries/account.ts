import { createHash } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client";
import {
  accounts,
  auditLog,
  userDecorations,
  userEquippedBadges,
  userEquippedFrames,
  userNotifications,
  users,
} from "../schema";
import { parseInput, UUID_REGEX } from "./cursor";

/**
 * Owner data export and account deletion.
 *
 * Deletion never hard-deletes a user: claims, point_events, submissions and
 * audit_log reference the UUID and the ledger is append-only. Instead the row
 * becomes a deterministic tombstone that keeps its UUID and history while all
 * personal/auth fields are cleared. OAuth links, sessions, notifications,
 * decoration shelves and queued email bodies are removed in the same
 * transaction.
 */

const uuidSchema = z.string().regex(UUID_REGEX, "must be a UUID");
const validDateSchema = z
  .date()
  .refine((value) => !Number.isNaN(value.getTime()), "must be a valid Date");

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function toIsoRequired(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

/**
 * Deterministic synthetic negative GitHub ID for a deleted account. GitHub
 * IDs are always positive, so the tombstone can never collide with a real
 * account; the hash keeps it unique and within signed bigint range.
 */
export function deriveDeletedGitHubId(userId: string): bigint {
  const digest = createHash("sha256")
    .update(`osquest:deleted-user:${userId}`, "utf8")
    .digest("hex");
  const value = BigInt(`0x${digest.slice(0, 15)}`);
  return -(value + 1n);
}

function deletedLogin(userId: string): string {
  return `deleted-${userId}`;
}

// ---------------------------------------------------------------------------
// Data export
// ---------------------------------------------------------------------------

const exportAccountSchema = z
  .object({
    userId: uuidSchema,
    now: validDateSchema.optional(),
  })
  .strict();
export type ExportAccountInput = z.input<typeof exportAccountSchema>;

export interface AccountExportClaim {
  readonly id: string;
  readonly status: string;
  readonly statusReason: string | null;
  readonly difficultyAtClaim: string | null;
  readonly ratingAtClaim: number;
  readonly pointsAtClaim: number;
  readonly claimedAt: string;
  readonly resolvedPrNodeId: string | null;
  readonly resolvedPrUrl: string | null;
  readonly resolvedPrNumber: number | null;
  readonly issueId: string;
  readonly issueNumber: number;
  readonly issueTitle: string;
  readonly repoFullName: string;
  readonly issueUrl: string;
}

export interface AccountExportPointEvent {
  readonly id: string;
  readonly claimId: string | null;
  readonly prNodeId: string;
  readonly prUrl: string;
  readonly points: number;
  readonly reason: string;
  readonly meta: Record<string, unknown>;
  readonly createdAt: string;
}

export interface AccountExportSubmission {
  readonly id: string;
  readonly repoUrl: string;
  readonly owner: string;
  readonly name: string;
  readonly pitch: string;
  readonly submitterIsOwner: boolean | null;
  readonly submitterDeclaredMaintainer: boolean;
  readonly status: string;
  readonly checkState: string;
  readonly rejectReason: string | null;
  readonly curatedSummary: string | null;
  readonly difficultyHint: string | null;
  readonly difficultyHintIssueCount: number | null;
  readonly createdAt: string;
  readonly reviewedAt: string | null;
  readonly updatedAt: string;
}

export interface AccountExportNotification {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly body: string;
  readonly href: string | null;
  readonly payload: Record<string, unknown>;
  readonly readAt: string | null;
  readonly createdAt: string;
}

export interface AccountExportDecoration {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly rarity: string;
  readonly kind: string;
  readonly assetRef: string;
  readonly awardedAt: string | null;
}

export interface AccountExportData {
  readonly formatVersion: 1;
  readonly exportedAt: string;
  readonly user: {
    readonly id: string;
    readonly githubId: string;
    readonly login: string;
    readonly name: string | null;
    readonly email: string | null;
    readonly emailVerified: string | null;
    readonly avatarUrl: string | null;
    readonly image: string | null;
    readonly role: string;
    readonly profilePublic: boolean;
    readonly emailNotifications: boolean;
    readonly createdAt: string;
    readonly updatedAt: string;
  };
  readonly linkedAccounts: readonly {
    readonly provider: string;
    readonly providerAccountId: string;
    readonly type: string;
    readonly scope: string | null;
    readonly createdAt: string;
  }[];
  readonly totals: {
    readonly allTimePoints: string;
    readonly eventCount: string;
  };
  readonly claims: readonly AccountExportClaim[];
  readonly pointEvents: readonly AccountExportPointEvent[];
  readonly submissions: readonly AccountExportSubmission[];
  readonly notifications: readonly AccountExportNotification[];
  readonly decorations: {
    readonly owned: readonly AccountExportDecoration[];
    readonly equippedFrameKey: string | null;
    readonly equippedBadgeKeys: readonly string[];
  };
}

export type ExportAccountResult =
  | { readonly kind: "ok"; readonly data: AccountExportData }
  | { readonly kind: "not_found" }
  | { readonly kind: "deleted" };

/**
 * Export everything stored about the signed-in user except credentials:
 * session tokens and OAuth tokens are never stored/selected and are excluded.
 */
export async function exportAccount(
  db: Database,
  input: ExportAccountInput,
): Promise<ExportAccountResult> {
  const parsed = parseInput(exportAccountSchema, input);
  const exportedAt = (parsed.now ?? new Date()).toISOString();

  return db.transaction(
    async (tx) => {
      const [user] = await tx.select().from(users).where(eq(users.id, parsed.userId)).limit(1);
      if (user === undefined) return { kind: "not_found" as const };
      if (user.deletedAt !== null) return { kind: "deleted" as const };

      const linkedAccounts = await tx
        .select({
          provider: accounts.provider,
          providerAccountId: accounts.providerAccountId,
          type: accounts.type,
          scope: accounts.scope,
          createdAt: accounts.createdAt,
        })
        .from(accounts)
        .where(eq(accounts.userId, user.id))
        .orderBy(asc(accounts.provider), asc(accounts.providerAccountId));

      const totals = await tx.execute<{
        all_time_points: string;
        event_count: string;
      }>(sql`
        SELECT
          COALESCE(SUM(points), 0)::bigint::text AS all_time_points,
          COUNT(*)::bigint::text AS event_count
        FROM point_events
        WHERE user_id = ${user.id}::uuid
      `);

      const claimRows = await tx.execute<{
        id: string;
        status: string;
        status_reason: string | null;
        difficulty_at_claim: string | null;
        rating_at_claim: number | string;
        points_at_claim: number | string;
        claimed_at: Date | string;
        resolved_pr_node_id: string | null;
        resolved_pr_url: string | null;
        resolved_pr_number: number | string | null;
        issue_id: string;
        issue_number: number | string;
        issue_title: string;
        repo_owner: string;
        repo_name: string;
      }>(sql`
        SELECT
          c.id,
          c.status::text AS status,
          c.status_reason,
          c.difficulty_at_claim::text AS difficulty_at_claim,
          c.rating_at_claim,
          c.points_at_claim,
          c.claimed_at,
          c.resolved_pr_node_id,
          c.resolved_pr_url,
          c.resolved_pr_number,
          i.id AS issue_id,
          i.number AS issue_number,
          i.title AS issue_title,
          r.owner AS repo_owner,
          r.name AS repo_name
        FROM claims c
        JOIN issues i ON i.id = c.issue_id
        JOIN repos r ON r.id = i.repo_id
        WHERE c.user_id = ${user.id}::uuid
        ORDER BY c.claimed_at DESC, c.id DESC
      `);

      const eventRows = await tx.execute<{
        id: string;
        claim_id: string | null;
        pr_node_id: string;
        pr_url: string;
        points: number | string;
        reason: string;
        meta: Record<string, unknown>;
        created_at: Date | string;
      }>(sql`
        SELECT id, claim_id, pr_node_id, pr_url, points, reason::text AS reason, meta, created_at
        FROM point_events
        WHERE user_id = ${user.id}::uuid
        ORDER BY created_at DESC, id DESC
      `);

      const submissionRows = await tx.execute<{
        id: string;
        repo_url: string;
        owner: string;
        name: string;
        pitch: string;
        submitter_is_owner: boolean | null;
        submitter_declared_maintainer: boolean;
        status: string;
        check_state: string;
        reject_reason: string | null;
        curated_summary: string | null;
        difficulty_hint: string | null;
        difficulty_hint_issue_count: number | string | null;
        created_at: Date | string;
        reviewed_at: Date | string | null;
        updated_at: Date | string;
      }>(sql`
        SELECT
          id, repo_url, owner::text AS owner, name::text AS name, pitch,
          submitter_is_owner, submitter_declared_maintainer,
          status::text AS status, check_state::text AS check_state,
          reject_reason, curated_summary, difficulty_hint::text AS difficulty_hint,
          difficulty_hint_issue_count, created_at, reviewed_at, updated_at
        FROM submissions
        WHERE submitted_by = ${user.id}::uuid
        ORDER BY created_at DESC, id DESC
      `);

      const notificationRows = await tx.execute<{
        id: string;
        kind: string;
        title: string;
        body: string;
        href: string | null;
        payload: Record<string, unknown>;
        read_at: Date | string | null;
        created_at: Date | string;
      }>(sql`
        SELECT id, kind::text AS kind, title, body, href, payload, read_at, created_at
        FROM user_notifications
        WHERE user_id = ${user.id}::uuid
        ORDER BY created_at DESC, id DESC
      `);

      const decorationRows = await tx.execute<{
        key: string;
        name: string;
        description: string;
        rarity: string;
        kind: string;
        asset_ref: string;
        awarded_at: Date | string | null;
      }>(sql`
        SELECT d.key, d.name, d.description, d.rarity::text AS rarity,
          d.kind::text AS kind, d.asset_ref, ud.awarded_at
        FROM user_decorations ud
        JOIN decorations d ON d.id = ud.decoration_id
        WHERE ud.user_id = ${user.id}::uuid
        ORDER BY ud.awarded_at DESC NULLS LAST, d.key ASC
      `);

      const frameRows = await tx.execute<{ key: string }>(sql`
        SELECT d.key
        FROM user_equipped_frames f
        JOIN decorations d ON d.id = f.decoration_id
        WHERE f.user_id = ${user.id}::uuid
        LIMIT 1
      `);
      const badgeRows = await tx.execute<{ key: string }>(sql`
        SELECT d.key
        FROM user_equipped_badges b
        JOIN decorations d ON d.id = b.decoration_id
        WHERE b.user_id = ${user.id}::uuid
        ORDER BY b.slot ASC
      `);

      return {
        kind: "ok" as const,
        data: {
          formatVersion: 1 as const,
          exportedAt,
          user: {
            id: user.id,
            githubId: user.githubId.toString(),
            login: user.login,
            name: user.name,
            email: user.email,
            emailVerified: toIso(user.emailVerified),
            avatarUrl: user.avatarUrl,
            image: user.image,
            role: user.role,
            profilePublic: user.profilePublic,
            emailNotifications: user.emailNotifications,
            createdAt: toIsoRequired(user.createdAt),
            updatedAt: toIsoRequired(user.updatedAt),
          },
          linkedAccounts: linkedAccounts.map((row) => ({
            provider: row.provider,
            providerAccountId: row.providerAccountId,
            type: row.type,
            scope: row.scope,
            createdAt: toIsoRequired(row.createdAt),
          })),
          totals: {
            allTimePoints: totals.rows[0]?.all_time_points ?? "0",
            eventCount: totals.rows[0]?.event_count ?? "0",
          },
          claims: claimRows.rows.map((row) => ({
            id: row.id,
            status: row.status,
            statusReason: row.status_reason,
            difficultyAtClaim: row.difficulty_at_claim,
            ratingAtClaim: Number(row.rating_at_claim),
            pointsAtClaim: Number(row.points_at_claim),
            claimedAt: toIsoRequired(row.claimed_at),
            resolvedPrNodeId: row.resolved_pr_node_id,
            resolvedPrUrl: row.resolved_pr_url,
            resolvedPrNumber:
              row.resolved_pr_number === null ? null : Number(row.resolved_pr_number),
            issueId: row.issue_id,
            issueNumber: Number(row.issue_number),
            issueTitle: row.issue_title,
            repoFullName: `${row.repo_owner}/${row.repo_name}`,
            issueUrl: `https://github.com/${row.repo_owner}/${row.repo_name}/issues/${row.issue_number}`,
          })),
          pointEvents: eventRows.rows.map((row) => ({
            id: row.id,
            claimId: row.claim_id,
            prNodeId: row.pr_node_id,
            prUrl: row.pr_url,
            points: Number(row.points),
            reason: row.reason,
            meta: row.meta,
            createdAt: toIsoRequired(row.created_at),
          })),
          submissions: submissionRows.rows.map((row) => ({
            id: row.id,
            repoUrl: row.repo_url,
            owner: row.owner,
            name: row.name,
            pitch: row.pitch,
            submitterIsOwner: row.submitter_is_owner,
            submitterDeclaredMaintainer: row.submitter_declared_maintainer,
            status: row.status,
            checkState: row.check_state,
            rejectReason: row.reject_reason,
            curatedSummary: row.curated_summary,
            difficultyHint: row.difficulty_hint,
            difficultyHintIssueCount:
              row.difficulty_hint_issue_count === null
                ? null
                : Number(row.difficulty_hint_issue_count),
            createdAt: toIsoRequired(row.created_at),
            reviewedAt: toIso(row.reviewed_at),
            updatedAt: toIsoRequired(row.updated_at),
          })),
          notifications: notificationRows.rows.map((row) => ({
            id: row.id,
            kind: row.kind,
            title: row.title,
            body: row.body,
            href: row.href,
            payload: row.payload,
            readAt: toIso(row.read_at),
            createdAt: toIsoRequired(row.created_at),
          })),
          decorations: {
            owned: decorationRows.rows.map((row) => ({
              key: row.key,
              name: row.name,
              description: row.description,
              rarity: row.rarity,
              kind: row.kind,
              assetRef: row.asset_ref,
              awardedAt: toIso(row.awarded_at),
            })),
            equippedFrameKey: frameRows.rows[0]?.key ?? null,
            equippedBadgeKeys: badgeRows.rows.map((row) => row.key),
          },
        },
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

// ---------------------------------------------------------------------------
// Account deletion
// ---------------------------------------------------------------------------

const deleteAccountSchema = z
  .object({
    userId: uuidSchema,
    now: validDateSchema.optional(),
  })
  .strict();
export type DeleteAccountInput = z.input<typeof deleteAccountSchema>;

export type DeleteAccountResult =
  | { readonly kind: "deleted"; readonly deletedAt: Date }
  | { readonly kind: "already_deleted"; readonly deletedAt: Date }
  | { readonly kind: "not_found" };

/**
 * Anonymize the signed-in user in one transaction. Keeps the UUID, claims,
 * ledger events, submissions and audit history; removes auth links, sessions,
 * notifications, equipped/owned decorations and queued emails. Sets the
 * deterministic tombstone login/GitHub ID, clears profile fields, bans the
 * tombstone and appends a PII-free `user.deleted` audit entry.
 */
export async function deleteAccount(
  db: Database,
  input: DeleteAccountInput,
): Promise<DeleteAccountResult> {
  const parsed = parseInput(deleteAccountSchema, input);
  const now = parsed.now ?? new Date();

  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({
        id: users.id,
        email: users.email,
        deletedAt: users.deletedAt,
      })
      .from(users)
      .where(eq(users.id, parsed.userId))
      .for("update");
    if (user === undefined) return { kind: "not_found" as const };
    if (user.deletedAt !== null) {
      return { kind: "already_deleted" as const, deletedAt: user.deletedAt };
    }

    // Auth state and personal surfaces go first so no live session or queued
    // message can outlive the tombstone.
    await tx.delete(accounts).where(eq(accounts.userId, user.id));
    await tx.execute(sql`DELETE FROM sessions WHERE user_id = ${user.id}::uuid`);
    await tx.delete(userEquippedBadges).where(eq(userEquippedBadges.userId, user.id));
    await tx.delete(userEquippedFrames).where(eq(userEquippedFrames.userId, user.id));
    await tx.delete(userDecorations).where(eq(userDecorations.userId, user.id));
    await tx.delete(userNotifications).where(eq(userNotifications.userId, user.id));

    // Queued/sent email bodies for this person are not part of the ledger.
    // Remove direct notification emails and every delivery tied to their
    // submissions (their email address, login and pitch can be in the body).
    const emailMatch =
      user.email !== null ? sql`OR lower(recipient) = lower(${user.email})` : sql``;
    await tx.execute(sql`
      DELETE FROM email_deliveries
      WHERE submission_id IN (
          SELECT id FROM submissions WHERE submitted_by = ${user.id}::uuid
        )
        OR key LIKE ${`decoration_unlocked:${user.id}:%`}
        OR EXISTS (
          SELECT 1 FROM point_events pe
          WHERE pe.user_id = ${user.id}::uuid
            AND email_deliveries.key = 'points_awarded:' || pe.id::text
        )
        ${emailMatch}
    `);

    const [tombstone] = await tx
      .update(users)
      .set({
        githubId: deriveDeletedGitHubId(user.id),
        login: deletedLogin(user.id),
        name: null,
        email: null,
        emailVerified: null,
        avatarUrl: null,
        image: null,
        role: "user",
        bannedAt: now,
        deletedAt: now,
        profilePublic: false,
        emailNotifications: false,
        abuseFlaggedAt: null,
        abuseFlagReason: null,
        claimsCheckedAt: null,
      })
      .where(eq(users.id, user.id))
      .returning({ id: users.id, deletedAt: users.deletedAt });
    if (tombstone?.deletedAt === null || tombstone === undefined) {
      throw new Error("Account tombstone update returned no deleted_at");
    }

    await tx.insert(auditLog).values({
      actorId: user.id,
      action: "user.deleted",
      target: user.id,
      meta: {},
    });

    return { kind: "deleted" as const, deletedAt: tombstone.deletedAt };
  });
}
