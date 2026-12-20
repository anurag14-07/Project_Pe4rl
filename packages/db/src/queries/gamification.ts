import {
  computeStreak,
  DECORATION_CATALOG,
  type DecorationMerge,
  decorationByKey,
  MAX_EQUIPPED_BADGES,
  renderDecorationUnlockedEmail,
} from "@osquest/core";
import { eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client";
import {
  decorations,
  userDecorations,
  userEquippedBadges,
  userEquippedFrames,
  users,
} from "../schema";
import { decodeCursor, encodeCursor, parseInput, UUID_REGEX } from "./cursor";
import {
  insertNotificationEmail,
  insertUserNotification,
  trimSiteUrl,
} from "./notification-outbox";
import type { Page } from "./repos";

/**
 * Part 09 gamification persistence helpers: catalog sync, deterministic
 * decoration evaluation inputs, idempotent awards with notifications/emails,
 * public profile and settings reads/writes, points history and notifications.
 *
 * Business rules (tier boundaries, decoration predicates, streak math) stay in
 * @osquest/core; this module only gathers ledger facts and persists outcomes.
 */

const uuidSchema = z.string().regex(UUID_REGEX);
const validDateSchema = z
  .date()
  .refine((value) => !Number.isNaN(value.getTime()), "must be a valid Date");

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function toIso(value: Date | string | null): string | null {
  return value === null ? null : toDate(value).toISOString();
}

function toInt(value: number | string | null): number | null {
  if (value === null) return null;
  const parsed = typeof value === "number" ? value : Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

// ---------------------------------------------------------------------------
// Decoration catalog
// ---------------------------------------------------------------------------

/**
 * Upsert the pure catalog from @osquest/core into `decorations` keyed by the
 * stable decoration key. Safe to run at every worker tick.
 */
export async function ensureDecorationCatalog(db: Database): Promise<number> {
  for (const decoration of DECORATION_CATALOG) {
    await db
      .insert(decorations)
      .values({
        key: decoration.key,
        name: decoration.name,
        description: decoration.description,
        rarity: decoration.rarity,
        kind: decoration.kind,
        assetRef: decoration.assetRef,
      })
      .onConflictDoUpdate({
        target: decorations.key,
        set: {
          name: decoration.name,
          description: decoration.description,
          rarity: decoration.rarity,
          kind: decoration.kind,
          assetRef: decoration.assetRef,
        },
      });
  }
  return DECORATION_CATALOG.length;
}

// ---------------------------------------------------------------------------
// Worker evaluation inputs and user pagination
// ---------------------------------------------------------------------------

const listDecorationUsersSchema = z
  .object({
    afterUserId: uuidSchema.optional(),
    limit: z.number().int().min(1).max(1000).default(200),
  })
  .strict();
export type ListDecorationUsersInput = z.input<typeof listDecorationUsersSchema>;

export interface DecorationUserPage {
  readonly userIds: string[];
  readonly nextAfterUserId: string | null;
}

/**
 * Non-banned users with at least one ledger row, keyset-paginated by user id
 * for the nightly evaluate-decorations job.
 */
export async function listDecorationUsers(
  db: Database,
  input: ListDecorationUsersInput = {},
): Promise<DecorationUserPage> {
  const parsed = parseInput(listDecorationUsersSchema, input);
  const after = parsed.afterUserId ?? null;
  const result = await db.execute<{ user_id: string }>(sql`
    SELECT DISTINCT pe.user_id
    FROM point_events pe
    JOIN users u ON u.id = pe.user_id
    WHERE u.banned_at IS NULL
      AND (${after}::uuid IS NULL OR pe.user_id > ${after}::uuid)
    ORDER BY pe.user_id ASC
    LIMIT ${parsed.limit + 1}
  `);
  const rows = result.rows;
  const hasMore = rows.length > parsed.limit;
  const pageRows = hasMore ? rows.slice(0, parsed.limit) : rows;
  const userIds = pageRows.map((row) => row.user_id);
  const last = userIds[userIds.length - 1];
  return {
    userIds,
    nextAfterUserId: hasMore && last !== undefined ? last : null,
  };
}

const userIdInputSchema = z.object({ userId: uuidSchema }).strict();
export type DecorationInputsInput = z.input<typeof userIdInputSchema>;

export interface DecorationInputs {
  readonly totalPoints: number;
  readonly merges: readonly DecorationMerge[];
}

interface RawMergeRow extends Record<string, unknown> {
  readonly points: number | string;
  readonly created_at: Date | string;
  readonly repo_key: string;
  readonly language: string | null;
  readonly repo_stars: number | string | null;
  readonly repo_listed_at: Date | string | null;
  readonly rating_at_claim: number | string | null;
}

/**
 * Gather the ledger facts deterministic decoration rules need. New award rows
 * carry `repoFullName`, `repoLanguage`, `repoStars`, `repoListedAt` and
 * `ratingAtClaim` in `meta`; legacy rows fall back to claim/issue/repo joins.
 */
export async function getDecorationInputs(
  db: Database,
  input: DecorationInputsInput,
): Promise<DecorationInputs> {
  const { userId } = parseInput(userIdInputSchema, input);
  const totals = await db.execute<{ total_points: string }>(sql`
    SELECT COALESCE(SUM(points), 0)::bigint::text AS total_points
    FROM point_events
    WHERE user_id = ${userId}::uuid
  `);
  const totalPoints = Number.parseInt(totals.rows[0]?.total_points ?? "0", 10);

  const mergeRows = await db.execute<RawMergeRow>(sql`
    SELECT
      pe.points,
      pe.created_at,
      COALESCE(
        NULLIF(btrim(pe.meta->>'repoFullName'), ''),
        NULLIF(btrim(r.full_name::text), ''),
        'unknown/repo'
      ) AS repo_key,
      COALESCE(NULLIF(btrim(pe.meta->>'repoLanguage'), ''), r.primary_language) AS language,
      COALESCE(
        CASE
          WHEN (pe.meta->>'repoStars') ~ '^\\d+$' THEN (pe.meta->>'repoStars')::int
        END,
        r.stars
      ) AS repo_stars,
      COALESCE(
        CASE
          WHEN (pe.meta->>'repoListedAt') ~ '^\\d{4}-\\d{2}-\\d{2}T' THEN (pe.meta->>'repoListedAt')::timestamptz
        END,
        r.listed_at
      ) AS repo_listed_at,
      COALESCE(
        CASE
          WHEN (pe.meta->>'ratingAtClaim') ~ '^-?\\d+$' THEN (pe.meta->>'ratingAtClaim')::int
        END,
        c.rating_at_claim
      ) AS rating_at_claim
    FROM point_events pe
    LEFT JOIN claims c ON c.id = pe.claim_id
    LEFT JOIN issues i ON i.id = c.issue_id
    LEFT JOIN repos r ON r.id = i.repo_id
    WHERE pe.user_id = ${userId}::uuid
      AND pe.reason = 'merged_pr'::point_reason
    ORDER BY pe.created_at ASC, pe.id ASC
  `);

  const merges: DecorationMerge[] = mergeRows.rows.map((row) => ({
    points: toInt(row.points) ?? 0,
    createdAtMs: toDate(row.created_at).getTime(),
    repoKey: row.repo_key.trim().toLowerCase(),
    language: row.language,
    repoStars: toInt(row.repo_stars),
    repoListedAtMs: row.repo_listed_at === null ? null : toDate(row.repo_listed_at).getTime(),
    ratingAtClaim: toInt(row.rating_at_claim),
  }));

  return {
    totalPoints: Number.isFinite(totalPoints) ? totalPoints : 0,
    merges,
  };
}

// ---------------------------------------------------------------------------
// Award decorations (idempotent, with notification/email)
// ---------------------------------------------------------------------------

const awardDecorationsSchema = z
  .object({
    userId: uuidSchema,
    keys: z.array(z.string().trim().min(1).max(100)).max(DECORATION_CATALOG.length),
    now: validDateSchema,
    siteUrl: z.string().url().optional(),
  })
  .strict();
export type AwardDecorationsInput = z.input<typeof awardDecorationsSchema>;

export type AwardDecorationsResult =
  | {
      readonly kind: "ok";
      readonly userId: string;
      /** Decoration keys inserted on this call only, in catalog order. */
      readonly newlyAwarded: string[];
      readonly notificationsCreated: number;
      readonly emailsQueued: number;
      /** Requested keys that are not in the catalog or database. */
      readonly unknownKeys: string[];
    }
  | { readonly kind: "user_not_found" };

/**
 * Insert newly unlocked decorations for one user inside a transaction.
 * Existing `(user_id, decoration_id)` rows are left untouched, so repeated
 * calls create no duplicate decorations, notifications or emails.
 */
export async function awardDecorations(
  db: Database,
  input: AwardDecorationsInput,
): Promise<AwardDecorationsResult> {
  const parsed = parseInput(awardDecorationsSchema, input);
  const requested = [...new Set(parsed.keys)];
  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({
        id: users.id,
        login: users.login,
        email: users.email,
        emailNotifications: users.emailNotifications,
      })
      .from(users)
      .where(eq(users.id, parsed.userId));
    if (user === undefined) return { kind: "user_not_found" as const };

    if (requested.length === 0) {
      return {
        kind: "ok" as const,
        userId: user.id,
        newlyAwarded: [],
        notificationsCreated: 0,
        emailsQueued: 0,
        unknownKeys: [],
      };
    }

    const catalogRows = await tx
      .select({
        id: decorations.id,
        key: decorations.key,
        name: decorations.name,
        description: decorations.description,
      })
      .from(decorations)
      .where(inArray(decorations.key, requested));
    const byKey = new Map(catalogRows.map((row) => [row.key, row]));
    const unknownKeys = requested.filter((key) => !byKey.has(key));

    const catalogRowsInOrder = DECORATION_CATALOG.map((entry) => byKey.get(entry.key)).filter(
      (row): row is (typeof catalogRows)[number] => row !== undefined,
    );

    const insertedIds: string[] = [];
    if (catalogRowsInOrder.length > 0) {
      const inserted = await tx
        .insert(userDecorations)
        .values(
          catalogRowsInOrder.map((row) => ({
            userId: user.id,
            decorationId: row.id,
            awardedAt: parsed.now,
          })),
        )
        .onConflictDoNothing({ target: [userDecorations.userId, userDecorations.decorationId] })
        .returning({ decorationId: userDecorations.decorationId });
      for (const row of inserted) insertedIds.push(row.decorationId);
    }
    const insertedSet = new Set(insertedIds);
    const newlyAwardedRows = catalogRowsInOrder.filter((row) => insertedSet.has(row.id));

    let notificationsCreated = 0;
    let emailsQueued = 0;
    for (const row of newlyAwardedRows) {
      const definition = decorationByKey(row.key);
      if (definition === null) continue;
      const notificationInserted = await insertUserNotification(tx, {
        userId: user.id,
        kind: "decoration_unlocked",
        dedupeKey: `decoration_unlocked:${user.id}:${row.key}`,
        title: `Decoration unlocked: ${row.name}`,
        body: row.description,
        href: `/u/${user.login}`,
        payload: {
          decorationId: row.id,
          decorationKey: row.key,
          rarity: definition.rarity,
          kind: definition.kind,
          assetRef: definition.assetRef,
        },
        createdAt: parsed.now,
      });
      if (notificationInserted) notificationsCreated += 1;

      if (parsed.siteUrl !== undefined && user.email !== null && user.emailNotifications) {
        const rendered = renderDecorationUnlockedEmail({
          login: user.login,
          decorationName: row.name,
          decorationDescription: row.description,
          profileUrl: `${trimSiteUrl(parsed.siteUrl)}/u/${user.login}`,
        });
        const queued = await insertNotificationEmail(tx, {
          key: `decoration_unlocked:${user.id}:${row.key}`,
          kind: "decoration_unlocked",
          recipient: user.email,
          rendered,
        });
        if (queued) emailsQueued += 1;
      }
    }

    return {
      kind: "ok" as const,
      userId: user.id,
      newlyAwarded: newlyAwardedRows.map((row) => row.key),
      notificationsCreated,
      emailsQueued,
      unknownKeys,
    };
  });
}

// ---------------------------------------------------------------------------
// Profile and settings reads
// ---------------------------------------------------------------------------

export interface ProfileDecoration {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly rarity: "common" | "rare" | "epic" | "legendary";
  readonly kind: "frame" | "badge" | "name_effect";
  readonly assetRef: string;
  readonly awardedAt: string | null;
}

export interface ProfileMergedPr {
  readonly eventId: string;
  readonly repoFullName: string | null;
  readonly prNumber: number | null;
  readonly prUrl: string;
  readonly points: number;
  readonly awardedAt: string;
}

export interface ProfileActivityDay {
  readonly day: string;
  readonly count: number;
}

export interface PublicProfile {
  readonly userId: string;
  readonly login: string;
  readonly avatarUrl: string | null;
  readonly profilePublic: boolean;
  readonly isOwner: boolean;
  /** Exact SUM(points) from point_events (the ledger wins over any view). */
  readonly totalPoints: string;
  readonly monthPoints: string;
  readonly mergedPrCount: string;
  readonly streak: { readonly current: number; readonly best: number };
  readonly decorations: readonly ProfileDecoration[];
  readonly equippedFrameKey: string | null;
  readonly equippedBadgeKeys: readonly string[];
  readonly mergedPrs: readonly ProfileMergedPr[];
  readonly activity: readonly ProfileActivityDay[];
}

export type PublicProfileResult =
  | { readonly kind: "ok"; readonly profile: PublicProfile }
  | { readonly kind: "not_found" }
  | { readonly kind: "private" };

const getPublicProfileSchema = z
  .object({
    login: z.string().trim().min(1).max(100),
    viewerUserId: uuidSchema.optional(),
    now: validDateSchema,
  })
  .strict();
export type GetPublicProfileInput = z.input<typeof getPublicProfileSchema>;

interface RawDecorationRow extends Record<string, unknown> {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly rarity: ProfileDecoration["rarity"];
  readonly kind: ProfileDecoration["kind"];
  readonly asset_ref: string;
  readonly awarded_at: Date | string | null;
}

async function loadOwnedDecorations(db: Database, userId: string): Promise<ProfileDecoration[]> {
  const result = await db.execute<RawDecorationRow>(sql`
    SELECT d.key, d.name, d.description, d.rarity, d.kind, d.asset_ref, ud.awarded_at
    FROM user_decorations ud
    JOIN decorations d ON d.id = ud.decoration_id
    WHERE ud.user_id = ${userId}::uuid
    ORDER BY ud.awarded_at DESC, d.key ASC
  `);
  return result.rows.map((row) => ({
    key: row.key,
    name: row.name,
    description: row.description,
    rarity: row.rarity,
    kind: row.kind,
    assetRef: row.asset_ref,
    awardedAt: toIso(row.awarded_at),
  }));
}

async function loadEquipped(
  db: Database,
  userId: string,
): Promise<{ frameKey: string | null; badgeKeys: string[] }> {
  const frames = await db.execute<{ key: string }>(sql`
    SELECT d.key
    FROM user_equipped_frames f
    JOIN decorations d ON d.id = f.decoration_id
    WHERE f.user_id = ${userId}::uuid
    LIMIT 1
  `);
  const badges = await db.execute<{ key: string }>(sql`
    SELECT d.key
    FROM user_equipped_badges b
    JOIN decorations d ON d.id = b.decoration_id
    WHERE b.user_id = ${userId}::uuid
    ORDER BY b.slot ASC
  `);
  return {
    frameKey: frames.rows[0]?.key ?? null,
    badgeKeys: badges.rows.map((row) => row.key),
  };
}

/**
 * Public profile by GitHub login. Private profiles are only visible to their
 * owner; banned accounts resolve as not found. All totals come from the
 * append-only ledger, and only public data (login, avatar, points,
 * decorations, merged PR links, activity counts) is returned.
 */
export async function getPublicProfile(
  db: Database,
  input: GetPublicProfileInput,
): Promise<PublicProfileResult> {
  const parsed = parseInput(getPublicProfileSchema, input);
  const [user] = await db
    .select({
      id: users.id,
      login: users.login,
      avatarUrl: users.avatarUrl,
      profilePublic: users.profilePublic,
      bannedAt: users.bannedAt,
    })
    .from(users)
    .where(eq(users.login, parsed.login))
    .limit(1);
  if (user === undefined || user.bannedAt !== null) return { kind: "not_found" };

  const isOwner = parsed.viewerUserId === user.id;
  if (!user.profilePublic && !isOwner) return { kind: "private" };

  const totals = await db.execute<{
    total_points: string;
    month_points: string;
    merged_pr_count: string;
  }>(sql`
    SELECT
      COALESCE(SUM(points), 0)::bigint::text AS total_points,
      COALESCE(
        SUM(points) FILTER (
          WHERE created_at >= (date_trunc('month', ${parsed.now.toISOString()}::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
        ),
        0
      )::bigint::text AS month_points,
      COUNT(*) FILTER (WHERE reason = 'merged_pr'::point_reason)::bigint::text AS merged_pr_count
    FROM point_events
    WHERE user_id = ${user.id}::uuid
  `);
  const totalsRow = totals.rows[0];

  const weeks = await db.execute<{ week_start: Date | string }>(sql`
    SELECT DISTINCT
      (date_trunc('week', created_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS week_start
    FROM point_events
    WHERE user_id = ${user.id}::uuid
      AND reason = 'merged_pr'::point_reason
    ORDER BY week_start ASC
  `);
  const streakResult = computeStreak(
    weeks.rows.map((row) => toDate(row.week_start).getTime()),
    parsed.now.getTime(),
  );

  const decorationsOwned = await loadOwnedDecorations(db, user.id);
  const equipped = await loadEquipped(db, user.id);

  const mergedPrs = await db.execute<{
    id: string;
    points: number | string;
    pr_url: string;
    created_at: Date | string;
    repo_full_name: string | null;
    pr_number: number | string | null;
  }>(sql`
    SELECT
      pe.id,
      pe.points,
      pe.pr_url,
      pe.created_at,
      COALESCE(NULLIF(btrim(pe.meta->>'repoFullName'), ''), r.full_name::text) AS repo_full_name,
      CASE
        WHEN (pe.meta->>'prNumber') ~ '^\\d+$' THEN (pe.meta->>'prNumber')::int
      END AS pr_number
    FROM point_events pe
    LEFT JOIN claims c ON c.id = pe.claim_id
    LEFT JOIN issues i ON i.id = c.issue_id
    LEFT JOIN repos r ON r.id = i.repo_id
    WHERE pe.user_id = ${user.id}::uuid
      AND pe.reason = 'merged_pr'::point_reason
    ORDER BY pe.created_at DESC, pe.id DESC
    LIMIT 20
  `);

  const activityStart = new Date(parsed.now.getTime());
  activityStart.setUTCHours(0, 0, 0, 0);
  activityStart.setUTCDate(activityStart.getUTCDate() - 364);
  const activity = await db.execute<{ day: string; event_count: string }>(sql`
    SELECT
      to_char((created_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS day,
      COUNT(*)::bigint::text AS event_count
    FROM point_events
    WHERE user_id = ${user.id}::uuid
      AND reason = 'merged_pr'::point_reason
      AND created_at >= ${activityStart.toISOString()}::timestamptz
    GROUP BY 1
    ORDER BY 1 ASC
  `);

  return {
    kind: "ok",
    profile: {
      userId: user.id,
      login: user.login,
      avatarUrl: user.avatarUrl,
      profilePublic: user.profilePublic,
      isOwner,
      totalPoints: totalsRow?.total_points ?? "0",
      monthPoints: totalsRow?.month_points ?? "0",
      mergedPrCount: totalsRow?.merged_pr_count ?? "0",
      streak: { current: streakResult.current, best: streakResult.best },
      decorations: decorationsOwned,
      equippedFrameKey: equipped.frameKey,
      equippedBadgeKeys: equipped.badgeKeys,
      mergedPrs: mergedPrs.rows.map((row) => ({
        eventId: row.id,
        repoFullName: row.repo_full_name,
        prNumber: toInt(row.pr_number),
        prUrl: row.pr_url,
        points: toInt(row.points) ?? 0,
        awardedAt: toDate(row.created_at).toISOString(),
      })),
      activity: activity.rows.map((row) => ({
        day: row.day,
        count: Number.parseInt(row.event_count, 10),
      })),
    },
  };
}

export interface ProfileSettings {
  readonly profilePublic: boolean;
  readonly emailNotifications: boolean;
  readonly ownedDecorations: readonly ProfileDecoration[];
  readonly equippedFrameKey: string | null;
  readonly equippedBadgeKeys: readonly string[];
}

export type GetProfileSettingsResult =
  { readonly kind: "ok"; readonly settings: ProfileSettings } | { readonly kind: "not_found" };

const getProfileSettingsSchema = z.object({ userId: uuidSchema }).strict();
export type GetProfileSettingsInput = z.input<typeof getProfileSettingsSchema>;

/** Owner-only settings: privacy/email toggles, owned shelf and equipped keys. */
export async function getProfileSettings(
  db: Database,
  input: GetProfileSettingsInput,
): Promise<GetProfileSettingsResult> {
  const { userId } = parseInput(getProfileSettingsSchema, input);
  const [user] = await db
    .select({
      id: users.id,
      profilePublic: users.profilePublic,
      emailNotifications: users.emailNotifications,
    })
    .from(users)
    .where(eq(users.id, userId));
  if (user === undefined) return { kind: "not_found" };

  const ownedDecorations = await loadOwnedDecorations(db, user.id);
  const equipped = await loadEquipped(db, user.id);
  return {
    kind: "ok",
    settings: {
      profilePublic: user.profilePublic,
      emailNotifications: user.emailNotifications,
      ownedDecorations,
      equippedFrameKey: equipped.frameKey,
      equippedBadgeKeys: equipped.badgeKeys,
    },
  };
}

// ---------------------------------------------------------------------------
// Profile settings mutations (privacy, email mute, equip frame/badges)
// ---------------------------------------------------------------------------

const updateProfileSettingsSchema = z
  .object({
    userId: uuidSchema,
    profilePublic: z.boolean().optional(),
    emailNotifications: z.boolean().optional(),
    /** Owned frame decoration key to equip, or null to unequip. */
    frameKey: z.string().trim().min(1).max(100).nullable().optional(),
    /** Owned badge keys in slot order (1..3); [] unequips all badges. */
    badgeKeys: z.array(z.string().trim().min(1).max(100)).max(MAX_EQUIPPED_BADGES).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.badgeKeys !== undefined && new Set(value.badgeKeys).size !== value.badgeKeys.length) {
      ctx.addIssue({
        code: "custom",
        path: ["badgeKeys"],
        message: "badgeKeys must be unique",
      });
    }
  });
export type UpdateProfileSettingsInput = z.input<typeof updateProfileSettingsSchema>;

export type UpdateProfileSettingsResult =
  | { readonly kind: "ok"; readonly settings: ProfileSettings }
  | { readonly kind: "not_found" }
  | { readonly kind: "not_owned"; readonly keys: string[] };

/**
 * Atomically update privacy/email toggles and equip one owned frame plus up to
 * three owned badges. Any key not owned with the right kind aborts the whole
 * change and returns the offending keys; the UI only renders owned options.
 */
export async function updateProfileSettings(
  db: Database,
  input: UpdateProfileSettingsInput,
): Promise<UpdateProfileSettingsResult> {
  const parsed = parseInput(updateProfileSettingsSchema, input);
  const outcome = await db.transaction(async (tx) => {
    const [user] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, parsed.userId))
      .for("update");
    if (user === undefined) return { kind: "not_found" as const };

    const invalidKeys: string[] = [];
    let frameDecorationId: string | null | undefined;
    if (parsed.frameKey !== undefined) {
      if (parsed.frameKey === null) {
        frameDecorationId = null;
      } else {
        const rows = await tx.execute<{ id: string }>(sql`
          SELECT d.id
          FROM decorations d
          JOIN user_decorations ud ON ud.decoration_id = d.id AND ud.user_id = ${user.id}::uuid
          WHERE d.key = ${parsed.frameKey} AND d.kind = 'frame'::decoration_kind
          LIMIT 1
        `);
        const row = rows.rows[0];
        if (row === undefined) {
          invalidKeys.push(parsed.frameKey);
        } else {
          frameDecorationId = row.id;
        }
      }
    }

    let badgeDecorationIds: string[] | undefined;
    if (parsed.badgeKeys !== undefined) {
      badgeDecorationIds = [];
      if (parsed.badgeKeys.length > 0) {
        const rows = await tx.execute<{ id: string; key: string }>(sql`
          SELECT d.id, d.key
          FROM decorations d
          JOIN user_decorations ud ON ud.decoration_id = d.id AND ud.user_id = ${user.id}::uuid
          WHERE d.kind = 'badge'::decoration_kind
            AND d.key IN (${sql.join(
              parsed.badgeKeys.map((key) => sql`${key}`),
              sql`, `,
            )})
        `);
        const byKey = new Map(rows.rows.map((row) => [row.key, row.id]));
        for (const key of parsed.badgeKeys) {
          const id = byKey.get(key);
          if (id === undefined) {
            invalidKeys.push(key);
          } else {
            badgeDecorationIds.push(id);
          }
        }
      }
    }

    if (invalidKeys.length > 0) {
      return { kind: "not_owned" as const, keys: invalidKeys };
    }

    if (parsed.profilePublic !== undefined || parsed.emailNotifications !== undefined) {
      await tx
        .update(users)
        .set({
          ...(parsed.profilePublic !== undefined ? { profilePublic: parsed.profilePublic } : {}),
          ...(parsed.emailNotifications !== undefined
            ? { emailNotifications: parsed.emailNotifications }
            : {}),
        })
        .where(eq(users.id, user.id));
    }

    if (frameDecorationId !== undefined) {
      if (frameDecorationId === null) {
        await tx.delete(userEquippedFrames).where(eq(userEquippedFrames.userId, user.id));
      } else {
        await tx
          .insert(userEquippedFrames)
          .values({ userId: user.id, decorationId: frameDecorationId })
          .onConflictDoUpdate({
            target: userEquippedFrames.userId,
            set: { decorationId: frameDecorationId },
          });
      }
    }

    if (badgeDecorationIds !== undefined) {
      await tx.delete(userEquippedBadges).where(eq(userEquippedBadges.userId, user.id));
      if (badgeDecorationIds.length > 0) {
        await tx.insert(userEquippedBadges).values(
          badgeDecorationIds.map((decorationId, index) => ({
            userId: user.id,
            slot: index + 1,
            decorationId,
          })),
        );
      }
    }

    return { kind: "ok" as const };
  });

  if (outcome.kind !== "ok") return outcome;
  const settings = await getProfileSettings(db, { userId: parsed.userId });
  if (settings.kind !== "ok") return { kind: "not_found" };
  return { kind: "ok", settings: settings.settings };
}

// ---------------------------------------------------------------------------
// Points history (owner-only, keyset paginated)
// ---------------------------------------------------------------------------

const listPointHistorySchema = z
  .object({
    userId: uuidSchema,
    cursor: z.string().trim().min(1).optional(),
    limit: z.number().int().min(1).max(100).default(20),
  })
  .strict();
export type ListPointHistoryInput = z.input<typeof listPointHistorySchema>;

const pointHistoryCursorSchema = z.object({
  t: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
  i: uuidSchema,
});

export interface PointHistoryEntry {
  readonly eventId: string;
  readonly points: number;
  readonly reason: "merged_pr" | "revert" | "bonus" | "adjustment";
  readonly prNodeId: string;
  readonly prUrl: string;
  readonly repoFullName: string | null;
  readonly prNumber: number | null;
  readonly createdAt: string;
}

/**
 * Every ledger row for a user, newest first, including negative reversals so
 * totals are fully explainable. Cursor is keyset on (created_at, id).
 */
export async function listUserPointHistory(
  db: Database,
  input: ListPointHistoryInput,
): Promise<Page<PointHistoryEntry>> {
  const parsed = parseInput(listPointHistorySchema, input);
  let cursor: { t: string; i: string } | undefined;
  if (parsed.cursor !== undefined) {
    const decoded = decodeCursor(parsed.cursor, pointHistoryCursorSchema);
    cursor = { t: decoded.t, i: decoded.i };
  }

  const cursorClause =
    cursor === undefined
      ? sql``
      : sql`AND (
          pe.created_at < ${cursor.t}::timestamptz
          OR (pe.created_at = ${cursor.t}::timestamptz AND pe.id < ${cursor.i}::uuid)
        )`;

  const result = await db.execute<{
    id: string;
    points: number | string;
    reason: PointHistoryEntry["reason"];
    pr_node_id: string;
    pr_url: string;
    created_at: Date | string;
    repo_full_name: string | null;
    pr_number: number | string | null;
  }>(sql`
    SELECT
      pe.id,
      pe.points,
      pe.reason,
      pe.pr_node_id,
      pe.pr_url,
      pe.created_at,
      COALESCE(NULLIF(btrim(pe.meta->>'repoFullName'), ''), r.full_name::text) AS repo_full_name,
      CASE
        WHEN (pe.meta->>'prNumber') ~ '^\\d+$' THEN (pe.meta->>'prNumber')::int
      END AS pr_number
    FROM point_events pe
    LEFT JOIN claims c ON c.id = pe.claim_id
    LEFT JOIN issues i ON i.id = c.issue_id
    LEFT JOIN repos r ON r.id = i.repo_id
    WHERE pe.user_id = ${parsed.userId}::uuid
      ${cursorClause}
    ORDER BY pe.created_at DESC, pe.id DESC
    LIMIT ${parsed.limit + 1}
  `);

  const hasMore = result.rows.length > parsed.limit;
  const pageRows = hasMore ? result.rows.slice(0, parsed.limit) : result.rows;
  const items: PointHistoryEntry[] = pageRows.map((row) => ({
    eventId: row.id,
    points: toInt(row.points) ?? 0,
    reason: row.reason,
    prNodeId: row.pr_node_id,
    prUrl: row.pr_url,
    repoFullName: row.repo_full_name,
    prNumber: toInt(row.pr_number),
    createdAt: toDate(row.created_at).toISOString(),
  }));
  const last = pageRows[pageRows.length - 1];
  return {
    items,
    nextCursor:
      hasMore && last !== undefined
        ? encodeCursor({ t: toDate(last.created_at).toISOString(), i: last.id })
        : null,
  };
}

// ---------------------------------------------------------------------------
// Lightweight notifications
// ---------------------------------------------------------------------------

export interface UserNotificationRecord {
  readonly id: string;
  readonly kind: "points_awarded" | "decoration_unlocked";
  readonly title: string;
  readonly body: string;
  readonly href: string | null;
  readonly payload: Record<string, unknown>;
  readonly readAt: string | null;
  readonly createdAt: string;
}

const listNotificationsSchema = z
  .object({
    userId: uuidSchema,
    limit: z.number().int().min(1).max(50).default(10),
  })
  .strict();
export type ListUnreadNotificationsInput = z.input<typeof listNotificationsSchema>;

/** Newest unread in-app notifications for the signed-in owner. */
export async function listUnreadNotifications(
  db: Database,
  input: ListUnreadNotificationsInput,
): Promise<UserNotificationRecord[]> {
  const parsed = parseInput(listNotificationsSchema, input);
  const rows = await db.execute<{
    id: string;
    kind: UserNotificationRecord["kind"];
    title: string;
    body: string;
    href: string | null;
    payload: Record<string, unknown>;
    read_at: Date | string | null;
    created_at: Date | string;
  }>(sql`
    SELECT id, kind, title, body, href, payload, read_at, created_at
    FROM user_notifications
    WHERE user_id = ${parsed.userId}::uuid
      AND read_at IS NULL
    ORDER BY created_at DESC, id DESC
    LIMIT ${parsed.limit}
  `);
  return rows.rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    href: row.href,
    payload: row.payload,
    readAt: toIso(row.read_at),
    createdAt: toDate(row.created_at).toISOString(),
  }));
}

const markNotificationReadSchema = z
  .object({
    userId: uuidSchema,
    notificationId: uuidSchema,
    now: validDateSchema,
  })
  .strict();
export type MarkNotificationReadInput = z.input<typeof markNotificationReadSchema>;

/** Mark one owned notification as read (idempotent). */
export async function markNotificationRead(
  db: Database,
  input: MarkNotificationReadInput,
): Promise<{ readonly kind: "ok" } | { readonly kind: "not_found" }> {
  const parsed = parseInput(markNotificationReadSchema, input);
  const updatedRows = await db.execute<{ id: string }>(sql`
    UPDATE user_notifications
    SET read_at = COALESCE(read_at, ${parsed.now.toISOString()}::timestamptz)
    WHERE id = ${parsed.notificationId}::uuid
      AND user_id = ${parsed.userId}::uuid
    RETURNING id
  `);
  return updatedRows.rows.length > 0 ? { kind: "ok" } : { kind: "not_found" };
}

const markAllNotificationsReadSchema = z
  .object({ userId: uuidSchema, now: validDateSchema })
  .strict();
export type MarkAllNotificationsReadInput = z.input<typeof markAllNotificationsReadSchema>;

/** Mark every unread notification for the user as read; returns the count. */
export async function markAllNotificationsRead(
  db: Database,
  input: MarkAllNotificationsReadInput,
): Promise<number> {
  const parsed = parseInput(markAllNotificationsReadSchema, input);
  const result = await db.execute<{ id: string }>(sql`
    UPDATE user_notifications
    SET read_at = ${parsed.now.toISOString()}::timestamptz
    WHERE user_id = ${parsed.userId}::uuid
      AND read_at IS NULL
    RETURNING id
  `);
  return result.rows.length;
}
