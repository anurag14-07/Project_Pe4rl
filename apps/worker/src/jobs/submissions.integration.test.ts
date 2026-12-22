import { evaluateSubmissionGates, pointsForRating, submissionRepoFactsSchema } from "@osquest/core";
import type { DatabaseHandle } from "@osquest/db";
import { createSubmission, getSubmissionForReview } from "@osquest/db";
import {
  openTestDatabase,
  resetTestData,
  resolveSafeTestDatabaseUrl,
} from "@osquest/db/test-support";
import pino from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createRuntime } from "../runtime";
import { type IssueUpsertRow, upsertIssuesAndClose } from "../store";
import { FakeGitHub, makeRepoFacts } from "../testing/fake-github";
import { readManualDifficultyHint } from "./sync-issues";

let hasTestDb = true;
try {
  resolveSafeTestDatabaseUrl();
} catch {
  hasTestDb = false;
}

const NOW = new Date("2026-12-17T12:00:00Z");
const PITCH =
  "A carefully written pitch about a repository that helps newcomers contribute safely.";
const PROJECT_NAME = "Octo Tool";
const WANTED_SUPPORT = "More newcomer issues and help triaging pull requests.";

let nextGithubId = 900_000_000_000n;
function nextGithubIdString(): string {
  nextGithubId += 1n;
  return nextGithubId.toString();
}

async function seedUser(
  handle: DatabaseHandle,
  options: { login?: string; email?: string | null } = {},
): Promise<{ userId: string; login: string }> {
  const login = options.login ?? `sub-${crypto.randomUUID().slice(0, 8)}`;
  const result = await handle.pool.query<{ id: string }>(
    "INSERT INTO users (github_id, login, email) VALUES ($1::bigint, $2, $3) RETURNING id::text AS id",
    [
      nextGithubIdString(),
      login,
      options.email === undefined ? "submitter@example.com" : options.email,
    ],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error("seedUser failed");
  return { userId: id, login };
}

async function seedSubmission(
  handle: DatabaseHandle,
  userId: string,
  repoUrl: string,
): Promise<string> {
  const created = await createSubmission(handle.db, {
    userId,
    repoUrl,
    pitch: PITCH,
    projectName: PROJECT_NAME,
    wantedSupport: WANTED_SUPPORT,
    now: NOW,
  });
  if (created.kind !== "created") {
    throw new Error(`seedSubmission failed: ${created.kind}`);
  }
  return created.submission.id;
}

function makeRuntime(
  handle: DatabaseHandle,
  fake: FakeGitHub,
  options: {
    now?: () => Date;
    fetchFn?: typeof fetch;
  } = {},
) {
  return createRuntime({
    pool: handle.pool,
    db: handle.db,
    github: fake,
    logger: pino({ level: "silent" }),
    boss: null,
    now: options.now ?? (() => new Date(NOW)),
    fetchFn:
      options.fetchFn ?? (async () => new Response(JSON.stringify({ ok: true }), { status: 200 })),
    siteUrl: "http://localhost:3000/",
    revalidateSecret: "test-revalidate-secret-0123456789",
    isDev: true,
  });
}

describe.runIf(hasTestDb)("check-submissions integration", () => {
  let handle: DatabaseHandle;
  let fake: FakeGitHub;

  beforeAll(() => {
    handle = openTestDatabase();
  });
  afterAll(async () => {
    await handle.close();
  });
  beforeEach(async () => {
    await resetTestData(handle);
    fake = new FakeGitHub();
  });

  it("fetches facts once and stores passed gates for a passing submission", async () => {
    const user = await seedUser(handle, { login: "octocat" });
    const id = await seedSubmission(handle, user.userId, "https://github.com/OctoCat/Good-Repo/");
    fake.repos.set(
      "octocat/good-repo",
      makeRepoFacts({
        owner: "octocat",
        name: "good-repo",
        licenseSpdx: "MIT",
        openIssuesCount: 5,
        pushedAt: new Date("2026-12-10T00:00:00Z"),
      }),
    );
    fake.readmes.set("octocat/good-repo", "# Good Repo\n\nHelps contributors find issues.");

    const runtime = makeRuntime(handle, fake);
    const stats = await runtime.runner.run("check-submissions", {});
    expect(stats.claimed).toBe(1);
    expect(stats.checked).toBe(1);
    expect(stats.autoRejected).toBe(0);
    expect(fake.calls.filter((call) => call.startsWith("getRepo:"))).toHaveLength(1);
    expect(fake.calls.filter((call) => call.startsWith("readme:"))).toHaveLength(1);

    const detail = await getSubmissionForReview(handle.db, { submissionId: id });
    expect(detail?.status).toBe("pending");
    expect(detail?.checkState).toBe("checked");
    expect(detail?.facts).not.toBeNull();
    expect(detail?.gates).toHaveLength(6);
    expect(detail?.gates.every((gate) => gate.passed)).toBe(true);

    const audits = await handle.pool.query<{ action: string }>(
      "SELECT action FROM audit_log WHERE target = $1 ORDER BY created_at",
      [id],
    );
    expect(audits.rows.map((row) => row.action)).toContain("submission.checked");

    // A second tick does not re-fetch the checked submission.
    const again = await runtime.runner.run("check-submissions", {});
    expect(again.claimed).toBe(0);
  });

  it("stores failed quality gates as advisory warnings instead of auto-rejecting", async () => {
    const user = await seedUser(handle, { login: "octocat", email: "submitter@example.com" });
    const id = await seedSubmission(handle, user.userId, "https://github.com/octocat/bad-repo");
    fake.repos.set(
      "octocat/bad-repo",
      makeRepoFacts({
        owner: "octocat",
        name: "bad-repo",
        isArchived: true,
        openIssuesCount: 5,
        pushedAt: new Date("2026-12-10T00:00:00Z"),
      }),
    );
    fake.readmes.set("octocat/bad-repo", "# Bad Repo\n\nStill has a readme.");

    const runtime = makeRuntime(handle, fake);
    const stats = await runtime.runner.run("check-submissions", {});
    expect(stats.autoRejected).toBe(0);
    expect(stats.checked).toBe(1);

    const detail = await getSubmissionForReview(handle.db, { submissionId: id });
    expect(detail?.status).toBe("pending");
    expect(detail?.checkState).toBe("checked");
    expect(detail?.rejectReason).toBeNull();
    const archivedGate = detail?.gates.find((gate) => gate.gate === "not_archived");
    expect(archivedGate?.passed).toBe(false);
  });

  it("treats a missing README as an advisory failed gate", async () => {
    const user = await seedUser(handle, { login: "octocat", email: null });
    const id = await seedSubmission(handle, user.userId, "https://github.com/octocat/no-readme");
    fake.repos.set(
      "octocat/no-readme",
      makeRepoFacts({ owner: "octocat", name: "no-readme", openIssuesCount: 5 }),
    );

    const runtime = makeRuntime(handle, fake);
    await runtime.runner.run("check-submissions", {});
    const detail = await getSubmissionForReview(handle.db, { submissionId: id });
    expect(detail?.status).toBe("pending");
    expect(detail?.checkState).toBe("checked");
    expect(detail?.rejectReason).toBeNull();
    expect(detail?.gates.find((gate) => gate.gate === "readme")?.passed).toBe(false);
  });

  it("auto-rejects private or missing repositories without recording a failure", async () => {
    const user = await seedUser(handle, { login: "octocat" });
    const missing = await seedSubmission(handle, user.userId, "https://github.com/octocat/missing");
    const good = await seedSubmission(handle, user.userId, "https://github.com/octocat/present");
    fake.repos.set(
      "octocat/present",
      makeRepoFacts({ owner: "octocat", name: "present", openIssuesCount: 5 }),
    );
    fake.readmes.set("octocat/present", "# Present\n\nDocs.");

    const runtime = makeRuntime(handle, fake);
    const stats = await runtime.runner.run("check-submissions", {});
    expect(stats.claimed).toBe(2);
    expect(stats.failed).toBe(0);
    expect(stats.autoRejected).toBe(1);
    expect(stats.checked).toBe(1);

    const rejected = await getSubmissionForReview(handle.db, { submissionId: missing });
    expect(rejected?.status).toBe("auto_rejected");
    expect(rejected?.checkState).toBe("checked");
    expect(rejected?.rejectReason).toBe("Private repositories can't be submitted.");
    const checked = await getSubmissionForReview(handle.db, { submissionId: good });
    expect(checked?.status).toBe("pending");
    expect(checked?.checkState).toBe("checked");
  });

  it("auto-rejects ownership mismatches before calling GitHub", async () => {
    const user = await seedUser(handle, { login: "not-octocat" });
    const id = await seedSubmission(
      handle,
      user.userId,
      "https://github.com/not-octocat/owned-elsewhere",
    );
    // Simulate a row whose owner no longer matches the submitter (for example a
    // rename or legacy row): the worker must re-check ownership before GitHub.
    await handle.pool.query(
      `UPDATE submissions
       SET owner = 'octocat', name = 'owned-elsewhere', repo_url = 'https://github.com/octocat/owned-elsewhere'
       WHERE id = $1`,
      [id],
    );
    const runtime = makeRuntime(handle, fake);
    const stats = await runtime.runner.run("check-submissions", {});
    expect(stats.autoRejected).toBe(1);
    expect(stats.checked).toBe(0);
    expect(fake.calls).toEqual([]);
    const detail = await getSubmissionForReview(handle.db, { submissionId: id });
    expect(detail?.status).toBe("auto_rejected");
    expect(detail?.checkState).toBe("checked");
    expect(detail?.rejectReason).toBe("You do not own this repository.");
  });

  it("records an unexpected fetch failure per item and keeps processing the batch", async () => {
    const user = await seedUser(handle, { login: "octocat" });
    const first = await seedSubmission(handle, user.userId, "https://github.com/octocat/one");
    const second = await seedSubmission(handle, user.userId, "https://github.com/octocat/two");
    void first;
    void second;
    // Force a non-404 error from the fake client for one item while the other succeeds.
    fake.repos.set(
      "octocat/one",
      makeRepoFacts({ owner: "octocat", name: "one", openIssuesCount: 5 }),
    );
    fake.readmes.set("octocat/one", "# One\n\nDocs.");
    const originalGetRepo = fake.getRepo.bind(fake);
    fake.getRepo = async (owner: string, name: string) => {
      if (owner.toLowerCase() === "octocat" && name.toLowerCase() === "two") {
        throw new Error("GitHub returned an unexpected 500");
      }
      return originalGetRepo(owner, name);
    };

    const runtime = makeRuntime(handle, fake);
    const stats = await runtime.runner.run("check-submissions", {});
    expect(stats.claimed).toBe(2);
    expect(stats.failed).toBe(1);
    expect(stats.checked).toBe(1);

    const failed = await getSubmissionForReview(handle.db, { submissionId: second });
    expect(failed?.status).toBe("pending");
    expect(failed?.checkState).toBe("failed");
    expect(failed?.checkError).toBe("GitHub returned an unexpected 500");
    const checked = await getSubmissionForReview(handle.db, { submissionId: first });
    expect(checked?.checkState).toBe("checked");
  });

  it("reclaims a stale checking row and uses stored rows on not-modified repo responses", async () => {
    const user = await seedUser(handle, { login: "octocat" });
    const id = await seedSubmission(handle, user.userId, "https://github.com/octocat/cached");
    await handle.pool.query("UPDATE submissions SET check_state = 'checking' WHERE id = $1", [id]);
    const updated = await handle.pool.query<{ updated_at: Date }>(
      "SELECT updated_at FROM submissions WHERE id = $1",
      [id],
    );
    const staleNow = new Date((updated.rows[0]?.updated_at ?? NOW).getTime() + 11 * 60_000);
    // Seed a stored repo row + a 304 response so the worker has to reuse stored facts.
    await handle.pool.query(
      `INSERT INTO repos (
         github_id, node_id, owner, name, full_name, stars, open_issues_count, pushed_at,
         github_created_at, default_branch, license_spdx, status, review_state
       ) VALUES ($1::bigint, $2, 'octocat', 'cached', 'octocat/cached', 50, 5,
         '2026-12-10T00:00:00Z', '2024-01-01T00:00:00Z', 'main', 'MIT', 'hidden', 'pending')`,
      [nextGithubIdString(), `R_${crypto.randomUUID().slice(0, 8)}`],
    );
    fake.repos.set("octocat/cached", { notModified: true });
    fake.readmes.set("octocat/cached", "# Cached\n\nStored facts.");

    const runtime = makeRuntime(handle, fake, { now: () => new Date(staleNow) });
    await runtime.runner.run("check-submissions", {});
    const detail = await getSubmissionForReview(handle.db, { submissionId: id });
    expect(detail?.checkState).toBe("checked");
    expect(detail?.status).toBe("pending");
    expect(detail?.facts?.fullName).toBe("octocat/cached");
  });
});

describe.runIf(hasTestDb)("manual difficulty hints", () => {
  let handle: DatabaseHandle;

  beforeAll(() => {
    handle = openTestDatabase();
  });
  afterAll(async () => {
    await handle.close();
  });
  beforeEach(async () => {
    await resetTestData(handle);
  });

  it("reads the stored hint and validates issue count bounds", () => {
    expect(readManualDifficultyHint({})).toBeNull();
    expect(readManualDifficultyHint({ manualDifficulty: "hard" })).toEqual({
      difficulty: "hard",
      issueCount: 3,
    });
    expect(
      readManualDifficultyHint({ manualDifficulty: "easy", manualDifficultyIssueCount: 7 }),
    ).toEqual({ difficulty: "easy", issueCount: 7 });
    expect(
      readManualDifficultyHint({ manualDifficulty: "easy", manualDifficultyIssueCount: 0 }),
    ).toBeNull();
    expect(readManualDifficultyHint({ manualDifficulty: "extreme" })).toBeNull();
  });

  it("applies the manual rating to the lowest-numbered issues even when AI rating is enabled", async () => {
    const repo = await handle.pool.query<{ id: string }>(
      `INSERT INTO repos (
         github_id, node_id, owner, name, full_name, stars, github_created_at,
         status, review_state, approved_at, listed_at
       ) VALUES ($1::bigint, $2, 'octocat', 'manual-hint', 'octocat/manual-hint', 100,
         '2024-01-01T00:00:00Z', 'listed', 'approved', $3, $3)
       RETURNING id::text AS id`,
      [nextGithubIdString(), `R_${crypto.randomUUID().slice(0, 8)}`, NOW],
    );
    const repoId = repo.rows[0]?.id;
    if (repoId === undefined) throw new Error("repo seed failed");

    const makeRow = (number: number, githubId: bigint): IssueUpsertRow => ({
      githubId,
      nodeId: `I_${number}`,
      number,
      title: `Issue ${number}`,
      bodyExcerpt: "A sufficiently detailed issue body.",
      mentionedFilesCount: 0,
      labels: [],
      commentsCount: 0,
      authorLogin: "alice",
      githubCreatedAt: new Date("2026-12-01T00:00:00Z"),
      githubUpdatedAt: new Date("2026-12-02T00:00:00Z"),
      rating: 1200,
      ratingSource: "heuristic",
      ratingReasons: ["base"],
      points: pointsForRating(1200),
    });

    const rows = [
      makeRow(30, nextGithubId + 3n),
      makeRow(10, nextGithubId + 1n),
      makeRow(20, nextGithubId + 2n),
    ];
    await upsertIssuesAndClose(handle.pool, repoId, rows, NOW, false, {
      aiEnabled: true,
      manualDifficulty: { difficulty: "hard", issueCount: 1 },
    });

    const result = await handle.pool.query<{
      number: number;
      rating: number;
      rating_source: string;
      rating_state: string;
      points: number;
    }>(
      "SELECT number, rating, rating_source, rating_state, points FROM issues WHERE repo_id = $1 ORDER BY number",
      [repoId],
    );
    expect(result.rows).toEqual([
      {
        number: 10,
        rating: 2000,
        rating_source: "manual",
        rating_state: "rated",
        points: pointsForRating(2000),
      },
      {
        number: 20,
        rating: 1200,
        rating_source: "heuristic",
        rating_state: "pending",
        points: pointsForRating(1200),
      },
      {
        number: 30,
        rating: 1200,
        rating_source: "heuristic",
        rating_state: "pending",
        points: pointsForRating(1200),
      },
    ]);
  });

  it("keeps the core gate evaluation consistent with stored facts", () => {
    const facts = submissionRepoFactsSchema.parse({
      githubId: "1296269",
      nodeId: "R_kgDOFake",
      fullName: "octocat/hello-world",
      description: null,
      primaryLanguage: "TypeScript",
      topics: [],
      licenseSpdx: "MIT",
      stars: 10,
      forks: 0,
      openIssuesCount: 3,
      pushedAt: "2026-12-01T00:00:00.000Z",
      githubCreatedAt: "2024-01-01T00:00:00.000Z",
      defaultBranch: "main",
      isArchived: false,
      isFork: false,
      readmePresent: true,
      readmeExcerpt: "Hello",
      fetchedAt: NOW.toISOString(),
    });
    expect(evaluateSubmissionGates({ facts, nowMs: NOW.getTime() }).passed).toBe(true);
  });
});
