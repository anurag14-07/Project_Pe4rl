import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "./client";
import {
  accounts,
  claims,
  issues,
  pointEvents,
  repoDiscoveryRequestItems,
  repoDiscoveryRequests,
  repoIngestionQueue,
  repos,
  submissions,
  users,
} from "./schema";
import { errorCode, openTestDatabase, resetTestData } from "./test-support/database";
import { createIssue, createRepo, createUser } from "./test-support/fixtures";

let handle: DatabaseHandle;

beforeAll(() => {
  handle = openTestDatabase();
});

beforeEach(async () => {
  await resetTestData(handle);
});

afterAll(async () => {
  await handle.close();
});

async function expectDbError(promise: Promise<unknown>, code: string): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeDefined();
  expect(errorCode(caught)).toBe(code);
}

describe("users constraints", () => {
  it("rejects duplicate github_id and case-insensitive duplicate login", async () => {
    const first = await createUser(handle, { githubId: 123n, login: "OctoCat" });
    await expectDbError(
      handle.db.insert(users).values({ githubId: 123n, login: "other-login" }),
      "23505",
    );
    await expectDbError(
      handle.db.insert(users).values({ githubId: 456n, login: "octocat" }),
      "23505",
    );
    expect(first.login).toBe("OctoCat");
  });

  it("allows multiple users without an email but rejects duplicate emails", async () => {
    await createUser(handle, { email: null });
    await createUser(handle, { email: null });
    await createUser(handle, { email: "Dev@Example.com" });
    await expectDbError(
      handle.db.insert(users).values({
        githubId: 999n,
        login: "third",
        email: "dev@example.com",
      }),
      "23505",
    );
  });
});

describe("Auth.js account link", () => {
  it("stores no OAuth token columns and ignores token fields passed by the adapter", async () => {
    const user = await createUser(handle);
    const adapterShaped = {
      userId: user.id,
      type: "oauth",
      provider: "github",
      providerAccountId: "424242",
      access_token: "gho_should_never_be_stored",
      refresh_token: "ghr_should_never_be_stored",
      id_token: "jwt_should_never_be_stored",
      expires_at: 1_900_000_000,
      token_type: "bearer",
      scope: "read:user",
    };
    await handle.db
      .insert(accounts)
      .values(adapterShaped as unknown as typeof accounts.$inferInsert);

    const columns = await handle.pool.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'accounts'",
    );
    const names = columns.rows.map((row) => row.column_name);
    for (const tokenColumn of [
      "access_token",
      "refresh_token",
      "id_token",
      "token_type",
      "expires_at",
      "session_state",
    ]) {
      expect(names).not.toContain(tokenColumn);
    }
    const stored = await handle.pool.query(
      "SELECT row_to_json(accounts)::text AS row FROM accounts",
    );
    expect(stored.rows).toHaveLength(1);
    expect(String(stored.rows[0]?.row)).not.toContain("gho_should_never_be_stored");
    expect(String(stored.rows[0]?.row)).not.toContain("ghr_should_never_be_stored");
    expect(String(stored.rows[0]?.row)).not.toContain("jwt_should_never_be_stored");
  });
});

describe("repos and issues constraints", () => {
  it("rejects duplicate repo full_name case-insensitively and non-positive counts", async () => {
    await createRepo(handle, { owner: "Acme", name: "Widget", fullName: "Acme/Widget" });
    await expectDbError(
      handle.db.insert(repos).values({
        githubId: 1n,
        nodeId: "R_dup",
        owner: "acme",
        name: "widget",
        fullName: "ACME/WIDGET",
        listedAt: new Date(),
      }),
      "23505",
    );
    await expectDbError(
      handle.db.insert(repos).values({
        githubId: 2n,
        nodeId: "R_neg",
        owner: "acme",
        name: "neg",
        fullName: "acme/neg",
        stars: -1,
        listedAt: new Date(),
      }),
      "23514",
    );
  });

  it("requires listed_at when status is listed", async () => {
    await expectDbError(
      handle.db.insert(repos).values({
        githubId: 3n,
        nodeId: "R_listed",
        owner: "acme",
        name: "listed",
        fullName: "acme/listed",
        status: "listed",
      }),
      "23514",
    );
    const hidden = await createRepo(handle, { status: "hidden", listedAt: null });
    expect(hidden.status).toBe("hidden");
  });

  it("rejects duplicate issue number within a repo but allows it across repos", async () => {
    const repoA = await createRepo(handle);
    const repoB = await createRepo(handle);
    const issue = await createIssue(handle, repoA.id, { number: 7 });
    await expectDbError(
      handle.db.insert(issues).values({
        githubId: 9001n,
        nodeId: "I_dup",
        repoId: repoA.id,
        number: 7,
        title: "dup",
        state: "open",
        githubCreatedAt: new Date(),
        githubUpdatedAt: new Date(),
        rating: 600,
        points: 60,
      }),
      "23505",
    );
    const other = await createIssue(handle, repoB.id, { number: 7 });
    expect(other.repoId).toBe(repoB.id);
    expect(issue.number).toBe(7);
  });

  it("allows nullable mentioned_files_count and rejects negative values", async () => {
    const repo = await createRepo(handle);
    const unset = await createIssue(handle, repo.id);
    expect(unset.mentionedFilesCount).toBeNull();
    const zero = await createIssue(handle, repo.id, { mentionedFilesCount: 0 });
    expect(zero.mentionedFilesCount).toBe(0);
    await expectDbError(createIssue(handle, repo.id, { mentionedFilesCount: -1 }), "23514");
  });

  it("enforces rating range/step, points = rating / 10 and array reasons", async () => {
    const repo = await createRepo(handle);

    for (const rating of [0, 490, 505, 2510, 2600, 3000]) {
      await expectDbError(createIssue(handle, repo.id, { rating, points: 0 }), "23514");
    }
    await expectDbError(createIssue(handle, repo.id, { rating: 600, points: 50 }), "23514");
    await expectDbError(
      createIssue(handle, repo.id, {
        rating: 600,
        points: 60,
        ratingReasons: "not-an-array" as unknown as string[],
      }),
      "23514",
    );

    const min = await createIssue(handle, repo.id, {
      rating: 500,
      points: 50,
      ratingSource: "manual",
      ratingReasons: ["Manual lowest rating."],
    });
    const max = await createIssue(handle, repo.id, {
      rating: 2500,
      points: 250,
      ratingSource: "ai",
      ratingModel: "test-model",
      ratingPromptVersion: "test-prompt",
      ratingInputHash: "a".repeat(64),
      ratingReasons: ["AI clamped to maximum."],
    });
    expect({ rating: min.rating, source: min.ratingSource, points: min.points }).toEqual({
      rating: 500,
      source: "manual",
      points: 50,
    });
    expect({ rating: max.rating, source: max.ratingSource, reasons: max.ratingReasons }).toEqual({
      rating: 2500,
      source: "ai",
      reasons: ["AI clamped to maximum."],
    });
  });

  it("requires AI rating metadata to be all-present or all-absent", async () => {
    const repo = await createRepo(handle);
    const legacyAi = await createIssue(handle, repo.id, {
      rating: 1140,
      points: 114,
      ratingSource: "ai",
      ratingModel: null,
      ratingPromptVersion: null,
      ratingInputHash: null,
    });
    expect(legacyAi.ratingSource).toBe("ai");

    await expectDbError(
      createIssue(handle, repo.id, {
        rating: 1140,
        points: 114,
        ratingSource: "ai",
        ratingModel: "test-model",
        ratingPromptVersion: null,
        ratingInputHash: "hash",
      }),
      "23514",
    );
    await expectDbError(
      createIssue(handle, repo.id, {
        rating: 1140,
        points: 114,
        ratingSource: "ai",
        ratingModel: "test-model",
        ratingPromptVersion: "v1",
        ratingInputHash: "",
      }),
      "23514",
    );
  });
});

describe("repository review, rating-state and ingestion-outbox constraints", () => {
  const baseRepo = {
    githubId: 11_000n,
    nodeId: "R_review",
    owner: "review-org",
    name: "review-repo",
    fullName: "review-org/review-repo",
    listedAt: new Date(),
  };

  it("defaults review_state to pending, rating_state to rated and quality gate to unknown", async () => {
    const [repo] = await handle.db
      .insert(repos)
      .values({
        githubId: 11_100n,
        nodeId: "R_defaults",
        owner: "defaults-org",
        name: "defaults-repo",
        fullName: "defaults-org/defaults-repo",
      })
      .returning();
    if (repo === undefined) throw new Error("repo insert returned no row");
    expect(repo.reviewState).toBe("pending");
    expect(repo.qualityGateStatus).toBe("unknown");
    expect(repo.discoveryEvidence).toEqual({});
    expect(repo.approvedAt).toBeNull();

    const [issue] = await handle.db
      .insert(issues)
      .values({
        githubId: 11_101n,
        nodeId: "I_defaults",
        repoId: repo.id,
        number: 1,
        title: "Default rating state",
        state: "open",
        githubCreatedAt: new Date(),
        githubUpdatedAt: new Date(),
        rating: 600,
        points: 60,
      })
      .returning();
    expect(issue?.ratingState).toBe("rated");
  });

  it("requires listed repos to be approved and approval metadata to agree with review_state", async () => {
    await expectDbError(
      handle.db.insert(repos).values({
        ...baseRepo,
        status: "listed",
        reviewState: "pending",
        approvedAt: null,
      }),
      "23514",
    );
    await expectDbError(
      handle.db.insert(repos).values({
        ...baseRepo,
        githubId: 11_001n,
        nodeId: "R_review_1",
        status: "hidden",
        reviewState: "approved",
        approvedAt: null,
      }),
      "23514",
    );
    await expectDbError(
      handle.db.insert(repos).values({
        ...baseRepo,
        githubId: 11_002n,
        nodeId: "R_review_2",
        status: "hidden",
        reviewState: "pending",
        approvedAt: new Date(),
      }),
      "23514",
    );
    await expectDbError(
      handle.db.insert(repos).values({
        ...baseRepo,
        githubId: 11_003n,
        nodeId: "R_review_3",
        status: "hidden",
        reviewState: "pending",
        approvedBy: (await createUser(handle)).id,
        approvedAt: null,
      }),
      "23514",
    );

    const approved = await createRepo(handle, {
      status: "listed",
      reviewState: "approved",
      approvedAt: new Date(),
    });
    expect(approved.reviewState).toBe("approved");
  });

  it("enforces dismissed reasons, review metadata and discovery evidence shape", async () => {
    await expectDbError(
      handle.db.insert(repos).values({
        ...baseRepo,
        githubId: 11_010n,
        nodeId: "R_dismiss_1",
        status: "hidden",
        reviewState: "dismissed",
        approvedAt: null,
        reviewReason: null,
      }),
      "23514",
    );
    await expectDbError(
      handle.db.insert(repos).values({
        ...baseRepo,
        githubId: 11_011n,
        nodeId: "R_dismiss_2",
        status: "hidden",
        reviewState: "dismissed",
        approvedAt: null,
        reviewReason: "   ",
      }),
      "23514",
    );
    const reviewer = await createUser(handle, { role: "admin" });
    await expectDbError(
      handle.db.insert(repos).values({
        ...baseRepo,
        githubId: 11_012n,
        nodeId: "R_reviewed_by",
        status: "hidden",
        reviewState: "pending",
        reviewedBy: reviewer.id,
        reviewedAt: null,
      }),
      "23514",
    );
    await expectDbError(
      handle.db.insert(repos).values({
        ...baseRepo,
        githubId: 11_013n,
        nodeId: "R_evidence",
        status: "hidden",
        reviewState: "pending",
        discoveryEvidence: [] as unknown as Record<string, unknown>,
      }),
      "23514",
    );

    const dismissed = await createRepo(handle, {
      status: "hidden",
      listedAt: null,
      reviewState: "dismissed",
      approvedAt: null,
      reviewReason: "Does not meet quality gates.",
      qualityGateStatus: "fail",
      discoveryEvidence: { source: "search", query: "stars:>=5" },
    });
    expect(dismissed.reviewState).toBe("dismissed");
    expect(dismissed.qualityGateStatus).toBe("fail");
  });

  it("accepts one outbox row per repo, rejects blank reasons and cascades with the repo", async () => {
    const repo = await createRepo(handle);
    await handle.db.insert(repoIngestionQueue).values({
      repoId: repo.id,
      reason: "admin_approved",
      requestedAt: new Date(),
    });
    await expectDbError(
      handle.db.insert(repoIngestionQueue).values({
        repoId: repo.id,
        reason: "admin_override",
      }),
      "23505",
    );
    const second = await createRepo(handle);
    await expectDbError(
      handle.db.insert(repoIngestionQueue).values({
        repoId: second.id,
        reason: "   ",
      }),
      "23514",
    );
    await handle.db.delete(repos).where(eq(repos.id, repo.id));
    const remaining = await handle.db
      .select()
      .from(repoIngestionQueue)
      .where(eq(repoIngestionQueue.repoId, repo.id));
    expect(remaining).toEqual([]);
  });
});

describe("claims constraints", () => {
  it("allows several users to hold active claims on the same issue", async () => {
    const repo = await createRepo(handle);
    const issue = await createIssue(handle, repo.id);
    const alice = await createUser(handle);
    const bob = await createUser(handle);

    const inserted = await handle.db
      .insert(claims)
      .values([
        {
          userId: alice.id,
          issueId: issue.id,
          difficultyAtClaim: "medium",
          ratingAtClaim: 1200,
          pointsAtClaim: 30,
          status: "active",
        },
        {
          userId: bob.id,
          issueId: issue.id,
          difficultyAtClaim: "medium",
          ratingAtClaim: 1200,
          pointsAtClaim: 30,
          status: "active",
        },
      ])
      .returning();
    expect(inserted).toHaveLength(2);
    expect(inserted.every((row) => row.status === "active")).toBe(true);
  });

  it("rejects the same user claiming the same issue twice", async () => {
    const repo = await createRepo(handle);
    const issue = await createIssue(handle, repo.id);
    const user = await createUser(handle);
    await handle.db.insert(claims).values({
      userId: user.id,
      issueId: issue.id,
      difficultyAtClaim: "easy",
      ratingAtClaim: 600,
      pointsAtClaim: 10,
    });
    await expectDbError(
      handle.db.insert(claims).values({
        userId: user.id,
        issueId: issue.id,
        difficultyAtClaim: "easy",
        ratingAtClaim: 600,
        pointsAtClaim: 10,
      }),
      "23505",
    );
  });

  it("rejects an invalid frozen rating at claim", async () => {
    const repo = await createRepo(handle);
    const issue = await createIssue(handle, repo.id);
    const user = await createUser(handle);
    for (const ratingAtClaim of [0, 505, 2510, 3100]) {
      await expectDbError(
        handle.db.insert(claims).values({
          userId: user.id,
          issueId: issue.id,
          difficultyAtClaim: null,
          ratingAtClaim,
          pointsAtClaim: 10,
        }),
        "23514",
      );
    }
  });

  it("accepts both legacy 100-step and new 10-step frozen ratings", async () => {
    const repo = await createRepo(handle);
    const issue = await createIssue(handle, repo.id);
    const legacyUser = await createUser(handle);
    const newUser = await createUser(handle);

    const legacy = await handle.db
      .insert(claims)
      .values({
        userId: legacyUser.id,
        issueId: issue.id,
        difficultyAtClaim: "hard",
        ratingAtClaim: 1700,
        pointsAtClaim: 170,
      })
      .returning();
    const modern = await handle.db
      .insert(claims)
      .values({
        userId: newUser.id,
        issueId: issue.id,
        difficultyAtClaim: null,
        ratingAtClaim: 1140,
        pointsAtClaim: 114,
      })
      .returning();
    expect(legacy[0]?.difficultyAtClaim).toBe("hard");
    expect(modern[0]).toMatchObject({
      difficultyAtClaim: null,
      ratingAtClaim: 1140,
      pointsAtClaim: 114,
    });
  });

  it("requires a resolved PR node id for merged claims", async () => {
    const repo = await createRepo(handle);
    const issue = await createIssue(handle, repo.id);
    const user = await createUser(handle);
    await expectDbError(
      handle.db.insert(claims).values({
        userId: user.id,
        issueId: issue.id,
        difficultyAtClaim: "easy",
        ratingAtClaim: 600,
        pointsAtClaim: 10,
        status: "merged",
      }),
      "23514",
    );
  });
});

describe("ledger uniqueness and idempotency", () => {
  it("blocks a duplicate (user_id, pr_node_id, reason) and supports ON CONFLICT DO NOTHING", async () => {
    const user = await createUser(handle);
    const values = {
      userId: user.id,
      prNodeId: "PR_kwDO123",
      prUrl: "https://example.invalid/pr/1",
      points: 30,
      reason: "merged_pr" as const,
    };
    const first = await handle.db
      .insert(pointEvents)
      .values(values)
      .onConflictDoNothing()
      .returning();
    expect(first).toHaveLength(1);

    const duplicate = await handle.db
      .insert(pointEvents)
      .values(values)
      .onConflictDoNothing()
      .returning();
    expect(duplicate).toHaveLength(0);

    await expectDbError(handle.db.insert(pointEvents).values(values), "23505");

    const samePrDifferentReason = await handle.db
      .insert(pointEvents)
      .values({ ...values, reason: "revert", points: -30 })
      .onConflictDoNothing()
      .returning();
    expect(samePrDifferentReason).toHaveLength(1);
  });
});

describe("submissions partial unique index", () => {
  it("allows only one pending submission per lower(repo_url)", async () => {
    const submitter = await createUser(handle);
    const base = {
      submittedBy: submitter.id,
      owner: "acme",
      name: "widget",
      pitch: "Great repo",
      repoUrl: "https://github.com/Acme/Widget",
    };
    const first = await handle.db.insert(submissions).values(base).returning();
    expect(first).toHaveLength(1);

    await expectDbError(
      handle.db.insert(submissions).values({
        ...base,
        repoUrl: "https://github.com/acme/widget",
        owner: "acme",
        name: "widget",
      }),
      "23505",
    );

    // Once the first one is no longer pending, a new pending submission is allowed.
    const reviewer = await createUser(handle, { role: "reviewer" });
    await handle.db
      .update(submissions)
      .set({
        status: "rejected",
        rejectReason: "Duplicate",
        reviewedBy: reviewer.id,
        reviewedAt: new Date(),
      })
      .where(eq(submissions.id, first[0]?.id ?? ""));

    const second = await handle.db
      .insert(submissions)
      .values({ ...base, repoUrl: "https://github.com/acme/widget/" })
      .returning();
    expect(second).toHaveLength(1);
  });

  it("rejects pending submissions that already carry review fields", async () => {
    const submitter = await createUser(handle);
    await expectDbError(
      handle.db.insert(submissions).values({
        submittedBy: submitter.id,
        owner: "acme",
        name: "widget",
        pitch: "pitch",
        repoUrl: "https://github.com/acme/widget",
        reviewedAt: new Date(),
      }),
      "23514",
    );
    await expectDbError(
      handle.db.insert(submissions).values({
        submittedBy: submitter.id,
        owner: "acme",
        name: "widget",
        pitch: "pitch",
        repoUrl: "https://github.com/acme/other",
        status: "approved",
        rejectReason: "nope",
        reviewedAt: new Date(),
      }),
      "23514",
    );
  });
});

describe("repo discovery requests constraints", () => {
  async function createRequest(overrides: Partial<typeof repoDiscoveryRequests.$inferInsert> = {}) {
    const admin = await createUser(handle, { role: "admin" });
    const [row] = await handle.db
      .insert(repoDiscoveryRequests)
      .values({ requestedBy: admin.id, ...overrides })
      .returning();
    if (row === undefined) throw new Error("request insert returned no row");
    return row;
  }

  it("enforces state/status consistency, bounded limits, object stats and non-blank errors", async () => {
    const admin = await createUser(handle, { role: "admin" });
    const base = { requestedBy: admin.id };
    const now = new Date();

    await expectDbError(
      handle.db.insert(repoDiscoveryRequests).values({
        ...base,
        status: "running",
        startedAt: null,
      }),
      "23514",
    );
    await expectDbError(
      handle.db.insert(repoDiscoveryRequests).values({
        ...base,
        status: "completed",
        startedAt: now,
        finishedAt: null,
      }),
      "23514",
    );
    await expectDbError(
      handle.db.insert(repoDiscoveryRequests).values({
        ...base,
        status: "failed",
        startedAt: now,
        finishedAt: now,
        errorMessage: null,
      }),
      "23514",
    );
    await expectDbError(
      handle.db.insert(repoDiscoveryRequests).values({ ...base, resultLimit: 0 }),
      "23514",
    );
    await expectDbError(
      handle.db.insert(repoDiscoveryRequests).values({ ...base, resultLimit: 51 }),
      "23514",
    );
    await expectDbError(
      handle.db.insert(repoDiscoveryRequests).values({
        ...base,
        stats: [] as unknown as Record<string, unknown>,
      }),
      "23514",
    );
    await expectDbError(
      handle.db.insert(repoDiscoveryRequests).values({ ...base, errorMessage: "   " }),
      "23514",
    );
    await expectDbError(
      handle.db.insert(repoDiscoveryRequests).values({
        ...base,
        status: "failed",
        startedAt: now,
        finishedAt: now,
        errorMessage: "   ",
      }),
      "23514",
    );
  });

  it("allows at most one queued or running request and releases the slot when finished", async () => {
    const first = await createRequest();

    await expectDbError(
      handle.db.insert(repoDiscoveryRequests).values({ requestedBy: first.requestedBy }),
      "23505",
    );
    await expectDbError(
      handle.db.insert(repoDiscoveryRequests).values({
        requestedBy: first.requestedBy,
        status: "running",
        startedAt: new Date(),
      }),
      "23505",
    );

    const now = new Date();
    await handle.db
      .update(repoDiscoveryRequests)
      .set({
        status: "completed",
        startedAt: now,
        finishedAt: now,
      })
      .where(eq(repoDiscoveryRequests.id, first.id));
    const second = await createRequest({ requestedBy: first.requestedBy });
    expect(second.status).toBe("queued");

    await expectDbError(
      handle.db.insert(repoDiscoveryRequests).values({ requestedBy: first.requestedBy }),
      "23505",
    );
  });

  it("maintains updated_at on update via trigger", async () => {
    const request = await createRequest({ updatedAt: new Date("2020-01-01T00:00:00Z") });
    const [updated] = await handle.db
      .update(repoDiscoveryRequests)
      .set({ stats: { touched: true } })
      .where(eq(repoDiscoveryRequests.id, request.id))
      .returning();
    expect(updated?.updatedAt.getTime()).toBeGreaterThan(request.updatedAt.getTime());
    expect(updated?.updatedAt.getTime()).toBeGreaterThan(new Date("2020-01-02").getTime());
  });

  it("enforces item positions, uniqueness, foreign keys and cascade deletes", async () => {
    const request = await createRequest();
    const repoA = await createRepo(handle);
    const repoB = await createRepo(handle);

    await expectDbError(
      handle.db.insert(repoDiscoveryRequestItems).values({
        requestId: request.id,
        repoId: repoA.id,
        position: 0,
      }),
      "23514",
    );

    await handle.db.insert(repoDiscoveryRequestItems).values({
      requestId: request.id,
      repoId: repoA.id,
      position: 1,
    });
    await expectDbError(
      handle.db.insert(repoDiscoveryRequestItems).values({
        requestId: request.id,
        repoId: repoB.id,
        position: 1,
      }),
      "23505",
    );
    await expectDbError(
      handle.db.insert(repoDiscoveryRequestItems).values({
        requestId: request.id,
        repoId: repoA.id,
        position: 2,
      }),
      "23505",
    );
    await expectDbError(
      handle.db.insert(repoDiscoveryRequestItems).values({
        requestId: request.id,
        repoId: "00000000-0000-4000-8000-000000000000",
        position: 2,
      }),
      "23503",
    );

    await handle.db.insert(repoDiscoveryRequestItems).values({
      requestId: request.id,
      repoId: repoB.id,
      position: 2,
    });
    await handle.db.delete(repos).where(eq(repos.id, repoB.id));
    expect(await handle.db.select().from(repoDiscoveryRequestItems)).toHaveLength(1);
    await handle.db.delete(repoDiscoveryRequests).where(eq(repoDiscoveryRequests.id, request.id));
    expect(await handle.db.select().from(repoDiscoveryRequestItems)).toEqual([]);
  });
});
