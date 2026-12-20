import { resolveDatabaseUrl, resolveTestDatabaseUrl } from "@osquest/config";
import { DECORATION_CATALOG } from "@osquest/core";
import { createDb } from "./client";
import { refreshLeaderboards } from "./queries";
import {
  auditLog,
  claims,
  decorations,
  httpCache,
  issues,
  jobRuns,
  pointEvents,
  repoMaintainers,
  repoSnapshots,
  repos,
  submissions,
  userDecorations,
  userEquippedBadges,
  userEquippedFrames,
  userNotifications,
  users,
} from "./schema";
import { seededUuid } from "./seed-ids";

const DAY_MS = 24 * 60 * 60 * 1000;

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

type SeedRatingSource = "heuristic" | "label" | "manual" | "ai";

const ISSUE_RATING_FIXTURES: ReadonlyArray<{
  readonly rating: number;
  readonly ratingSource: SeedRatingSource;
}> = [
  { rating: 500, ratingSource: "manual" },
  { rating: 520, ratingSource: "heuristic" },
  { rating: 600, ratingSource: "label" },
  { rating: 740, ratingSource: "ai" },
  { rating: 900, ratingSource: "manual" },
  { rating: 1100, ratingSource: "ai" },
  { rating: 1200, ratingSource: "heuristic" },
  { rating: 1300, ratingSource: "manual" },
  { rating: 1600, ratingSource: "ai" },
  { rating: 1700, ratingSource: "manual" },
  { rating: 1800, ratingSource: "heuristic" },
  { rating: 2000, ratingSource: "label" },
  { rating: 2200, ratingSource: "heuristic" },
  { rating: 2400, ratingSource: "ai" },
  { rating: 2500, ratingSource: "manual" },
];
const LANGUAGES = ["TypeScript", "Rust", "Python", "Go", "JavaScript"] as const;
const CLAIM_STATUSES = ["active", "merged", "abandoned", "expired", "rejected"] as const;
const SUBMISSION_STATUSES = ["pending", "approved", "rejected", "auto_rejected"] as const;
const MAINTAINER_SOURCES = ["contributor", "codeowners", "submitter"] as const;

/**
 * Deterministic, idempotent development seed: every row has a stable UUID derived
 * from its key and inserts use ON CONFLICT DO NOTHING. Never logs the target URL.
 */
async function main(): Promise<void> {
  const useTestDatabase = process.argv.includes("--test");
  if (!useTestDatabase && !process.argv.includes("--yes-dev")) {
    console.error(
      "Refusing to seed the development database without confirmation. Re-run with --yes-dev (pnpm db:seed:dev).",
    );
    process.exit(2);
  }
  const url = useTestDatabase ? resolveTestDatabaseUrl() : resolveDatabaseUrl();
  const handle = createDb(url, { max: 5, connectionTimeoutMillis: 15_000 });
  const now = new Date();

  try {
    // Users: 20 total, one admin, one reviewer, one banned.
    const userRows = Array.from({ length: 20 }, (_, index) => {
      const n = index + 1;
      const role =
        n === 1 ? ("admin" as const) : n === 2 ? ("reviewer" as const) : ("user" as const);
      return {
        id: seededUuid(`user:${n}`),
        githubId: BigInt(1_000_000 + n),
        login: `seed-user-${pad(n)}`,
        avatarUrl: `https://avatars.example.invalid/u/${n}`,
        role,
        name: n % 2 === 0 ? `Seed User ${n}` : null,
        email: n % 3 === 0 ? `seed-user-${pad(n)}@example.invalid` : null,
        bannedAt: n === 20 ? new Date(now.getTime() - 5 * DAY_MS) : null,
      };
    });
    const admin = userRows[0];
    const reviewer = userRows[1];
    if (admin === undefined || reviewer === undefined) {
      throw new Error("Seed user setup failed");
    }

    // Repos: 15 total (12 listed/approved, 2 hidden/pending candidates, 1 removed/approved).
    const repoRows = Array.from({ length: 15 }, (_, index) => {
      const n = index + 1;
      const owner = `seed-org-${(index % 5) + 1}`;
      const name = `seed-repo-${pad(n)}`;
      const status =
        index === 13
          ? ("hidden" as const)
          : index === 14
            ? ("removed" as const)
            : ("listed" as const);
      const reviewState = status === "hidden" ? ("pending" as const) : ("approved" as const);
      const language = LANGUAGES[index % LANGUAGES.length] ?? "TypeScript";
      const stars = 120 + index * 37;
      return {
        id: seededUuid(`repo:${n}`),
        githubId: BigInt(2_000_000 + n),
        nodeId: `R_seed_${pad(n, 3)}`,
        owner,
        name,
        fullName: `${owner}/${name}`,
        description: `Seed repository ${n} for ${language} tooling`,
        summary: `Curated summary for seed repository ${n}: fast, small and open source.`,
        primaryLanguage: language,
        topics: [language.toLowerCase(), index % 2 === 0 ? "cli" : "library", "open-source"],
        licenseSpdx: index % 3 === 0 ? "MIT" : "Apache-2.0",
        stars,
        forks: Math.floor(stars / 12),
        openIssuesCount: (index * 3) % 17,
        pushedAt: new Date(now.getTime() - (index + 1) * DAY_MS),
        githubCreatedAt: new Date(now.getTime() - (400 + index * 10) * DAY_MS),
        defaultBranch: "main",
        isArchived: false,
        isFork: index % 7 === 0,
        status,
        reviewState,
        approvedBy: reviewState === "approved" ? admin.id : null,
        approvedAt:
          reviewState === "approved" ? new Date(now.getTime() - (220 - index) * DAY_MS) : null,
        reviewedBy: reviewState === "approved" ? admin.id : null,
        reviewedAt:
          reviewState === "approved" ? new Date(now.getTime() - (220 - index) * DAY_MS) : null,
        reviewReason: reviewState === "approved" ? "Seed catalog approval." : null,
        discoveryEvidence:
          reviewState === "pending"
            ? { source: "seed", query: "topic:good-first-issue stars:>=5" }
            : { source: "seed" },
        qualityGateStatus: "pass" as const,
        listedAt: status === "listed" ? new Date(now.getTime() - (200 - index) * DAY_MS) : null,
        lastSyncedAt: new Date(now.getTime() - DAY_MS),
        syncEtag: `"seed-etag-${n}"`,
        // Pairs of repos share a score to exercise keyset tie-breaking.
        trendingScore: `${Math.max(1, 14 - Math.floor(index / 2))}.0000`,
      };
    });

    // Issues: 200 total across the 15 repos, covering the rating scale and sources.
    const issueRows = Array.from({ length: 200 }, (_, index) => {
      const n = index + 1;
      const repo = repoRows[index % repoRows.length];
      if (repo === undefined) {
        throw new Error("Seed repo setup failed");
      }
      const fixture = ISSUE_RATING_FIXTURES[index % ISSUE_RATING_FIXTURES.length];
      if (fixture === undefined) {
        throw new Error("Seed rating fixture setup failed");
      }
      const isAi = fixture.ratingSource === "ai";
      return {
        id: seededUuid(`issue:${n}`),
        githubId: BigInt(3_000_000 + n),
        nodeId: `I_seed_${pad(n, 4)}`,
        repoId: repo.id,
        number: Math.floor(index / repoRows.length) + 1,
        title: `Seed issue ${n}: task rated ${fixture.rating}`,
        bodyExcerpt: `Short excerpt for seed issue ${n}.`,
        state: index % 5 === 0 ? ("closed" as const) : ("open" as const),
        labels: [fixture.rating <= 1000 ? "good first issue" : "help wanted"],
        commentsCount: index % 11,
        authorLogin: `seed-author-${pad((index % 20) + 1)}`,
        githubCreatedAt: new Date(now.getTime() - (index + 1) * DAY_MS),
        githubUpdatedAt: new Date(now.getTime() - (index % 45) * DAY_MS),
        rating: fixture.rating,
        ratingSource: fixture.ratingSource,
        ratingState: "rated" as const,
        ratingReasons: [`Seeded rating ${fixture.rating} from ${fixture.ratingSource} fixture.`],
        ratingModel: isAi ? "seed-model" : null,
        ratingPromptVersion: isAi ? "seed-prompt" : null,
        ratingInputHash: isAi ? `seed-hash-${n}` : null,
        points: fixture.rating / 10,
        lastSyncedAt: new Date(now.getTime() - DAY_MS),
      };
    });

    // Claims: covers every status, plus two active claims on the same issue.
    const claimRows = Array.from({ length: 60 }, (_, index) => {
      const user = userRows[index % userRows.length];
      const issue = issueRows[index];
      if (user === undefined || issue === undefined) {
        throw new Error("Seed claim setup failed");
      }
      const status = CLAIM_STATUSES[index % CLAIM_STATUSES.length] ?? "active";
      return {
        id: seededUuid(`claim:${index + 1}`),
        userId: user.id,
        issueId: issue.id,
        difficultyAtClaim: null,
        ratingAtClaim: issue.rating,
        pointsAtClaim: issue.points,
        claimedAt: new Date(now.getTime() - (120 - (index % 90)) * DAY_MS),
        status,
        resolvedPrNodeId: status === "merged" ? `PR_seed_claim_${pad(index + 1, 3)}` : null,
      };
    });
    // Two users competing with active claims on issue 0 (allowed by design).
    const secondUser = userRows[1];
    const firstIssue = issueRows[0];
    if (secondUser !== undefined && firstIssue !== undefined) {
      claimRows.push({
        id: seededUuid("claim:active-competitor"),
        userId: secondUser.id,
        issueId: firstIssue.id,
        difficultyAtClaim: null,
        ratingAtClaim: firstIssue.rating,
        pointsAtClaim: firstIssue.points,
        claimedAt: new Date(now.getTime() - 10 * DAY_MS),
        status: "active",
        resolvedPrNodeId: null,
      });
    }

    const pointEventRows: Array<typeof pointEvents.$inferInsert> = [];
    const issueById = new Map(issueRows.map((issue) => [issue.id, issue]));
    const repoById = new Map(repoRows.map((repo) => [repo.id, repo]));
    let mergedIndex = 0;
    for (const [index, claim] of claimRows.entries()) {
      if (claim.status !== "merged" || claim.resolvedPrNodeId === null) {
        continue;
      }
      mergedIndex += 1;
      const eventAgeDays = index % 70;
      const claimIssue = issueById.get(claim.issueId);
      const claimRepo = claimIssue === undefined ? undefined : repoById.get(claimIssue.repoId);
      const prUrl = `https://github.com/${claimRepo?.fullName ?? "seed"}/pull/${mergedIndex}`;
      pointEventRows.push({
        id: seededUuid(`point:merged:${index}`),
        userId: claim.userId,
        claimId: claim.id,
        prNodeId: claim.resolvedPrNodeId,
        prUrl,
        points: claim.pointsAtClaim,
        reason: "merged_pr",
        meta: {
          difficulty: claim.difficultyAtClaim,
          rating: claim.ratingAtClaim,
          repoFullName: claimRepo?.fullName ?? null,
          repoLanguage: claimRepo?.primaryLanguage ?? null,
          repoStars: claimRepo?.stars ?? null,
          repoListedAt: claimRepo?.listedAt?.toISOString() ?? null,
          ratingAtClaim: claim.ratingAtClaim,
          prNumber: mergedIndex,
        },
        createdAt: new Date(now.getTime() - eventAgeDays * DAY_MS),
      });
      if (mergedIndex % 4 === 0) {
        pointEventRows.push({
          id: seededUuid(`point:revert:${index}`),
          userId: claim.userId,
          claimId: claim.id,
          prNodeId: claim.resolvedPrNodeId,
          prUrl,
          points: -claim.pointsAtClaim,
          reason: "revert",
          meta: { reason: "regression" },
          createdAt: new Date(now.getTime() - (eventAgeDays - 1) * DAY_MS),
        });
      }
    }
    for (const [index, user] of userRows.entries()) {
      pointEventRows.push({
        id: seededUuid(`point:bonus:${index}`),
        userId: user.id,
        claimId: null,
        prNodeId: `seed_bonus_${pad(index + 1)}`,
        prUrl: `https://github.com/seed-org-1/${repoRows[0]?.name ?? "seed-repo"}`,
        points: 15 + (index % 3) * 5,
        reason: "bonus",
        meta: { note: "community bonus" },
        createdAt: new Date(now.getTime() - (index % 30) * DAY_MS),
      });
      if (index % 2 === 0) {
        pointEventRows.push({
          id: seededUuid(`point:adjustment:${index}`),
          userId: user.id,
          claimId: null,
          prNodeId: `seed_adjust_${pad(index + 1)}`,
          prUrl: `https://github.com/seed-org-1/${repoRows[0]?.name ?? "seed-repo"}`,
          points: index % 4 === 0 ? -5 : 25,
          reason: "adjustment",
          meta: { note: "manual adjustment" },
          createdAt: new Date(now.getTime() - (index % 45) * DAY_MS),
        });
      }
    }

    // Submissions: every status, distinct URLs so only one pending per URL.
    const submissionRows = Array.from({ length: 6 }, (_, index) => {
      const status = SUBMISSION_STATUSES[index % SUBMISSION_STATUSES.length] ?? "pending";
      const reviewed = status === "approved" || status === "rejected";
      const rejected = status === "rejected" || status === "auto_rejected";
      const submitter = userRows[index % userRows.length];
      if (submitter === undefined) {
        throw new Error("Seed submission setup failed");
      }
      return {
        id: seededUuid(`submission:${index + 1}`),
        submittedBy: submitter.id,
        repoUrl: `https://github.com/seed-org-${(index % 5) + 1}/seed-submission-${index + 1}`,
        owner: `seed-org-${(index % 5) + 1}`,
        name: `seed-submission-${index + 1}`,
        pitch: `Seed submission ${index + 1} would be a great addition.`,
        submitterIsOwner: index % 2 === 0,
        status,
        rejectReason: rejected
          ? status === "auto_rejected"
            ? "Repository is archived"
            : "Not a fit yet"
          : null,
        reviewedBy: reviewed ? reviewer.id : null,
        reviewedAt: status === "pending" ? null : new Date(now.getTime() - (index + 1) * DAY_MS),
      };
    });

    const decorationRows = DECORATION_CATALOG.map((decoration) => ({
      id: seededUuid(`decoration:${decoration.key}`),
      key: decoration.key,
      name: decoration.name,
      description: decoration.description,
      rarity: decoration.rarity,
      kind: decoration.kind,
      assetRef: decoration.assetRef,
    }));
    const decorationIdByKey = new Map<string, string>(
      decorationRows.map((row) => [row.key, row.id]),
    );
    function seedDecorationId(key: string): string {
      const id = decorationIdByKey.get(key);
      if (id === undefined) throw new Error(`Seed decoration ${key} missing`);
      return id;
    }
    const userDecorationRows = userRows.slice(0, 10).flatMap((user, index) => {
      const keys = new Set<string>(["first_merge", "five_merges"]);
      if (index === 0) {
        for (const key of ["ten_merges", "polyglot_5", "frame_kindled", "frame_blazing"]) {
          keys.add(key);
        }
      }
      if (index < 4) keys.add("frame_kindled");
      return [...keys].map((key, keyIndex) => ({
        userId: user.id,
        decorationId: seedDecorationId(key),
        awardedAt: new Date(now.getTime() - (index * 3 + keyIndex + 1) * DAY_MS),
      }));
    });
    const firstSeedUser = userRows[0];
    const userEquippedFrameRows = userRows.slice(0, 4).map((user) => ({
      userId: user.id,
      decorationId: seedDecorationId("frame_kindled"),
    }));
    const userEquippedBadgeRows = userRows.slice(0, 10).flatMap((user, index) => {
      const keys =
        index === 0
          ? ["first_merge", "five_merges", "ten_merges"]
          : index < 3
            ? ["first_merge", "five_merges"]
            : ["first_merge"];
      return keys.map((key, slotIndex) => ({
        userId: user.id,
        slot: slotIndex + 1,
        decorationId: seedDecorationId(key),
      }));
    });
    const userNotificationRows =
      firstSeedUser === undefined
        ? []
        : [
            {
              id: seededUuid("notification:seed:points"),
              userId: firstSeedUser.id,
              kind: "points_awarded" as const,
              dedupeKey: `seed:points:${firstSeedUser.id}`,
              title: "+50 points",
              body: "A merged seed pull request earned 50 points.",
              href: "/points",
              payload: { points: 50 },
              createdAt: new Date(now.getTime() - 60 * 60 * 1000),
            },
            {
              id: seededUuid("notification:seed:decoration"),
              userId: firstSeedUser.id,
              kind: "decoration_unlocked" as const,
              dedupeKey: `seed:decoration:${firstSeedUser.id}`,
              title: "Decoration unlocked: First Merge",
              body: "Merged your first pull request.",
              href: `/u/${firstSeedUser.login}`,
              payload: { decorationKey: "first_merge" },
              readAt: new Date(now.getTime() - 30 * 60 * 1000),
              createdAt: new Date(now.getTime() - 2 * 60 * 60 * 1000),
            },
          ];

    const maintainerRows = repoRows.flatMap((repo, repoIndex) =>
      Array.from({ length: 1 + (repoIndex % 3) }, (_, k) => ({
        repoId: repo.id,
        githubLogin: `seed-maint-${pad(repoIndex + 1)}-${k + 1}`,
        source: MAINTAINER_SOURCES[k % MAINTAINER_SOURCES.length] ?? "contributor",
        rank: k,
      })),
    );

    const snapshotRows = repoRows
      .filter((repo) => repo.status === "listed")
      .flatMap((repo, repoIndex) =>
        Array.from({ length: 7 }, (_, dayOffset) => {
          const day = new Date(now.getTime() - dayOffset * DAY_MS).toISOString().slice(0, 10);
          const baseStars = 120 + repoRows.indexOf(repo) * 37;
          return {
            repoId: repo.id,
            day,
            stars: Math.max(0, baseStars - dayOffset * (2 + (repoIndex % 4))),
            forks: Math.max(0, Math.floor(baseStars / 12) - dayOffset),
            openIssues: Math.max(0, ((repoIndex * 3) % 17) + dayOffset),
          };
        }),
      );

    const jobRunRows = [
      {
        id: seededUuid("job:running"),
        name: "sync-repos",
        startedAt: new Date(now.getTime() - 5 * 60 * 1000),
        finishedAt: null,
        status: "running" as const,
        stats: { processed: 0 },
      },
      {
        id: seededUuid("job:succeeded"),
        name: "sync-issues",
        startedAt: new Date(now.getTime() - 3 * 60 * 60 * 1000),
        finishedAt: new Date(now.getTime() - 2 * 60 * 60 * 1000),
        status: "succeeded" as const,
        stats: { processed: 15, created: 0, updated: 15 },
      },
      {
        id: seededUuid("job:failed"),
        name: "compute-trending",
        startedAt: new Date(now.getTime() - 24 * 60 * 60 * 1000),
        finishedAt: new Date(now.getTime() - 23.5 * 60 * 60 * 1000),
        status: "failed" as const,
        stats: { error: "rate_limited" },
      },
    ];

    const cacheRows = [
      {
        cacheKey: "repos:seed-org-1/seed-repo-01",
        etag: '"seed-cache-etag-1"',
        lastModified: null,
        bodyHash: null,
        fetchedAt: new Date(now.getTime() - 60 * 60 * 1000),
      },
      {
        cacheKey: "issues:seed-org-1/seed-repo-01:page=1",
        etag: null,
        lastModified: "Wed, 01 Jan 2026 00:00:00 GMT",
        bodyHash: "seed-body-hash-2",
        fetchedAt: new Date(now.getTime() - 30 * 60 * 1000),
      },
    ];

    const auditRows = [
      {
        id: seededUuid("audit:1"),
        actorId: admin.id,
        action: "submission.approved",
        target: submissionRows[1]?.id ?? "seed-submission-2",
        meta: { note: "seed audit" },
      },
      {
        id: seededUuid("audit:2"),
        actorId: admin.id,
        action: "repo.listed",
        target: repoRows[0]?.fullName ?? "seed-repo",
        meta: { note: "seed audit" },
      },
      {
        id: seededUuid("audit:3"),
        actorId: null,
        action: "job.completed",
        target: "sync-issues",
        meta: { processed: 15 },
      },
    ];

    await handle.db.insert(users).values(userRows).onConflictDoNothing();
    await handle.db.insert(repos).values(repoRows).onConflictDoNothing();
    await handle.db.insert(repoMaintainers).values(maintainerRows).onConflictDoNothing();
    await handle.db.insert(repoSnapshots).values(snapshotRows).onConflictDoNothing();
    await handle.db.insert(issues).values(issueRows).onConflictDoNothing();
    await handle.db.insert(claims).values(claimRows).onConflictDoNothing();
    await handle.db.insert(pointEvents).values(pointEventRows).onConflictDoNothing();
    await handle.db.insert(submissions).values(submissionRows).onConflictDoNothing();
    await handle.db.insert(decorations).values(decorationRows).onConflictDoNothing();
    await handle.db.insert(userDecorations).values(userDecorationRows).onConflictDoNothing();
    await handle.db.insert(userEquippedFrames).values(userEquippedFrameRows).onConflictDoNothing();
    await handle.db.insert(userEquippedBadges).values(userEquippedBadgeRows).onConflictDoNothing();
    await handle.db.insert(userNotifications).values(userNotificationRows).onConflictDoNothing();
    await handle.db.insert(jobRuns).values(jobRunRows).onConflictDoNothing();
    await handle.db.insert(httpCache).values(cacheRows).onConflictDoNothing();
    await handle.db.insert(auditLog).values(auditRows).onConflictDoNothing();

    await refreshLeaderboards(handle.db);

    console.log(
      `Seed complete${useTestDatabase ? " (test database)" : ""}: ` +
        `${userRows.length} users, ${repoRows.length} repos, ${issueRows.length} issues, ` +
        `${claimRows.length} claims, ${pointEventRows.length} point events, ` +
        `${submissionRows.length} submissions, ${decorationRows.length} decorations.`,
    );
  } finally {
    await handle.close();
  }
}

try {
  await main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Seed failed: ${message}`);
  process.exit(1);
}
