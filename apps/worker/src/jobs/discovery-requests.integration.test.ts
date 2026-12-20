import type { DatabaseHandle } from "@osquest/db";
import {
  claimDiscoveryRequest,
  createOrGetDiscoveryRequest,
  DISCOVERY_REQUEST_STALE_ERROR,
  getLatestDiscoveryRequest,
} from "@osquest/db";
import {
  openTestDatabase,
  resetTestData,
  resolveSafeTestDatabaseUrl,
} from "@osquest/db/test-support";
import pino from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createRuntime } from "../runtime";
import { listRepoGithubIds, upsertRepoFacts } from "../store";
import { FakeGitHub, makeRepoFacts, rateLimitedSignal } from "../testing/fake-github";
import { DISCOVERY_REQUEST_STALE_MS } from "./process-discovery-requests";

let hasTestDb = true;
try {
  resolveSafeTestDatabaseUrl();
} catch {
  hasTestDb = false;
}

const NOW = new Date("2026-12-21T12:00:00Z");

let nextGithubId = 800_000n;
function nextId(): bigint {
  nextGithubId += 1n;
  return nextGithubId;
}

async function seedAdmin(handle: DatabaseHandle): Promise<string> {
  const suffix = crypto.randomUUID().slice(0, 8);
  const result = await handle.pool.query<{ id: string }>(
    `INSERT INTO users (github_id, login, role) VALUES ($1::bigint, $2, 'admin') RETURNING id::text AS id`,
    [nextId().toString(), `admin-${suffix}`],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error("seedAdmin failed");
  return id;
}

function passingFacts(overrides: Partial<ReturnType<typeof makeRepoFacts>> = {}) {
  const githubId = overrides.githubId ?? nextId();
  const owner = overrides.owner ?? `owner-${githubId}`;
  const name = overrides.name ?? `repo-${githubId}`;
  return makeRepoFacts({
    githubId,
    nodeId: `R_discover_${githubId}`,
    owner,
    name,
    fullName: `${owner}/${name}`,
    openIssuesCount: 6,
    licenseSpdx: "MIT",
    pushedAt: new Date("2026-12-01T00:00:00Z"),
    ...overrides,
  });
}

function makeRuntime(
  handle: DatabaseHandle,
  fake: FakeGitHub,
  now: () => Date = () => new Date(NOW),
) {
  return createRuntime({
    pool: handle.pool,
    db: handle.db,
    github: fake,
    logger: pino({ level: "silent" }),
    boss: null,
    now,
    fetchFn: (async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200 })) as typeof fetch,
    siteUrl: "http://localhost:3000",
    revalidateSecret: "test-revalidate-secret-0123456789",
    isDev: true,
  });
}

describe.runIf(hasTestDb)("process-discovery-requests integration", () => {
  let handle: DatabaseHandle;
  let fake: FakeGitHub;
  let runner: ReturnType<typeof makeRuntime>["runner"];

  beforeAll(() => {
    handle = openTestDatabase();
  });
  afterAll(async () => {
    await handle.close();
  });
  beforeEach(async () => {
    await resetTestData(handle);
    fake = new FakeGitHub();
    runner = makeRuntime(handle, fake).runner;
  });

  async function requestDiscovery(
    adminId: string,
    options: { now?: Date; resultLimit?: number } = {},
  ) {
    const result = await createOrGetDiscoveryRequest(handle.db, {
      actorId: adminId,
      now: options.now ?? NOW,
      ...(options.resultLimit === undefined ? {} : { resultLimit: options.resultLimit }),
    });
    if (result.kind !== "created") throw new Error(`Expected created, got ${result.kind}`);
    return result.request;
  }

  it("stores up to result_limit passing new candidates as pending+hidden and is idempotent", async () => {
    const adminId = await seedAdmin(handle);
    const request = await requestDiscovery(adminId, { resultLimit: 2 });
    const existingFacts = passingFacts({ owner: "already", name: "listed" });
    await upsertRepoFacts(handle.pool, existingFacts, { insertStatus: "listed" });
    const existingBefore = await handle.pool.query(
      "SELECT status::text AS status, review_state::text AS review_state, summary FROM repos WHERE github_id = $1",
      [existingFacts.githubId.toString()],
    );

    const first = passingFacts({ owner: "fresh", name: "one" });
    const archived = passingFacts({ owner: "bad", name: "archived", isArchived: true });
    const second = passingFacts({ owner: "fresh", name: "two" });
    const third = passingFacts({ owner: "fresh", name: "three" });
    fake.searchItems = [first, existingFacts, archived, second, third];

    const stats = await runner.run("process-discovery-requests", {});
    expect(stats).toMatchObject({
      claimed: 1,
      completed: 1,
      failed: 0,
      requeued: 0,
      staleTimedOut: 0,
    });

    const detail = await getLatestDiscoveryRequest(handle.db);
    expect(detail?.request).toMatchObject({
      id: request.id,
      status: "completed",
      startedAt: NOW,
      finishedAt: NOW,
      errorMessage: null,
      resultLimit: 2,
      stats: {
        queries: 6,
        candidatesFound: 4,
        rejected: 1,
        skippedExisting: 1,
        selected: 2,
        stored: 2,
      },
    });
    expect(detail?.items.map((item) => item.repo.fullName)).toEqual(["fresh/one", "fresh/two"]);
    expect(detail?.items.map((item) => item.repo)).toMatchObject([
      {
        status: "hidden",
        reviewState: "pending",
        qualityGateStatus: "pass",
        githubId: first.githubId.toString(),
        discoveryEvidence: {
          source: "search",
          query: "topic:good-first-issue stars:>=5",
          page: 1,
          perPage: 100,
          foundAt: NOW.toISOString(),
        },
      },
      {
        status: "hidden",
        reviewState: "pending",
        qualityGateStatus: "pass",
        githubId: second.githubId.toString(),
      },
    ]);

    // Gate failures and already-known repos are not inserted or touched.
    const allRepos = await handle.pool.query<{ github_id: string }>(
      "SELECT github_id::text AS github_id FROM repos ORDER BY github_id",
    );
    expect(allRepos.rows.map((row) => row.github_id).sort()).toEqual(
      [
        existingFacts.githubId.toString(),
        first.githubId.toString(),
        second.githubId.toString(),
      ].sort(),
    );
    const existingAfter = await handle.pool.query(
      "SELECT status::text AS status, review_state::text AS review_state, summary FROM repos WHERE github_id = $1",
      [existingFacts.githubId.toString()],
    );
    expect(existingAfter.rows).toEqual(existingBefore.rows);
    expect(await listRepoGithubIds(handle.pool)).toEqual(
      new Set([
        existingFacts.githubId.toString(),
        first.githubId.toString(),
        second.githubId.toString(),
      ]),
    );

    // Running again with no queued request is a no-op.
    const secondRun = await runner.run("process-discovery-requests", {});
    expect(secondRun).toMatchObject({ claimed: 0, completed: 0, failed: 0, requeued: 0 });
    expect((await getLatestDiscoveryRequest(handle.db))?.items).toHaveLength(2);

    // A new request seeing the same search results skips all known repos.
    const later = new Date(NOW.getTime() + 60_000);
    const laterRunner = makeRuntime(handle, fake, () => new Date(later)).runner;
    const nextRequest = await requestDiscovery(adminId, { now: later });
    const thirdRun = await laterRunner.run("process-discovery-requests", {});
    expect(thirdRun).toMatchObject({ claimed: 1, completed: 1 });
    const nextDetail = await getLatestDiscoveryRequest(handle.db);
    expect(nextDetail?.request.id).toBe(nextRequest.id);
    expect(nextDetail?.request.stats).toMatchObject({
      candidatesFound: 5,
      rejected: 1,
      skippedExisting: 3,
      selected: 1,
      stored: 1,
    });
    expect(nextDetail?.items.map((item) => item.repo.fullName)).toEqual(["fresh/three"]);
    const reposAfter = await handle.pool.query<{ github_id: string }>(
      "SELECT github_id::text AS github_id FROM repos ORDER BY github_id",
    );
    expect(reposAfter.rows).toHaveLength(4);
  }, 60_000);

  it("requeues the request and bubbles rate limits so the job can defer", async () => {
    const adminId = await seedAdmin(handle);
    const request = await requestDiscovery(adminId);
    fake.searchImpl = async () => {
      throw rateLimitedSignal();
    };

    await expect(runner.run("process-discovery-requests", {})).rejects.toThrow(/rate limit/i);

    const afterLimit = await getLatestDiscoveryRequest(handle.db);
    expect(afterLimit?.request).toMatchObject({
      id: request.id,
      status: "queued",
      startedAt: null,
      finishedAt: null,
      errorMessage: null,
      stats: {},
    });

    // The requeued request is claimable on the next tick once GitHub recovers.
    const good = passingFacts({ owner: "recovered", name: "repo" });
    fake.searchImpl = null;
    fake.searchItems = [good];
    const stats = await runner.run("process-discovery-requests", {});
    expect(stats).toMatchObject({ claimed: 1, completed: 1, requeued: 0 });
    const done = await getLatestDiscoveryRequest(handle.db);
    expect(done?.request.status).toBe("completed");
    expect(done?.items.map((item) => item.repo.fullName)).toEqual(["recovered/repo"]);
  }, 60_000);

  it("fails only the bad request with a scrubbed error and keeps the job healthy", async () => {
    const adminId = await seedAdmin(handle);
    const request = await requestDiscovery(adminId);
    fake.searchImpl = async () => {
      throw new Error(
        "GitHub search broke for postgres://admin:supersecret@db.example.com/app with token ghp_abcdef123456",
      );
    };

    const stats = await runner.run("process-discovery-requests", {});
    expect(stats).toMatchObject({ claimed: 1, completed: 0, failed: 1, requeued: 0 });
    expect(Array.isArray(stats.errors) && stats.errors.length).toBeGreaterThanOrEqual(1);

    const detail = await getLatestDiscoveryRequest(handle.db);
    expect(detail?.request).toMatchObject({
      id: request.id,
      status: "failed",
      startedAt: NOW,
      finishedAt: NOW,
    });
    expect(detail?.request.errorMessage).not.toBeNull();
    expect(detail?.request.errorMessage).not.toContain("supersecret");
    expect(detail?.request.errorMessage).not.toContain("ghp_abcdef123456");
    expect(detail?.request.errorMessage?.length).toBeLessThanOrEqual(1000);
    expect(detail?.items).toEqual([]);
    expect(await handle.pool.query("SELECT 1 FROM repos")).toMatchObject({ rowCount: 0 });

    // The failed request no longer blocks a new request for the admin.
    const good = passingFacts({ owner: "after", name: "failure" });
    fake.searchImpl = null;
    fake.searchItems = [good];
    const later = new Date(NOW.getTime() + 60_000);
    const laterRunner = makeRuntime(handle, fake, () => new Date(later)).runner;
    const retry = await requestDiscovery(adminId, { now: later });
    const recovered = await laterRunner.run("process-discovery-requests", {});
    expect(recovered).toMatchObject({ claimed: 1, completed: 1, failed: 0 });
    const recoveredDetail = await getLatestDiscoveryRequest(handle.db);
    expect(recoveredDetail?.request.id).toBe(retry.id);
    expect(recoveredDetail?.request.status).toBe("completed");
  }, 60_000);

  it("expires stale running requests before claiming work", async () => {
    const adminId = await seedAdmin(handle);
    const staleAt = new Date(NOW.getTime() - DISCOVERY_REQUEST_STALE_MS - 60_000);
    const stale = await requestDiscovery(adminId, { now: staleAt });
    const claimed = await claimDiscoveryRequest(handle.db, { now: staleAt });
    expect(claimed.kind).toBe("claimed");

    const stats = await runner.run("process-discovery-requests", {});
    expect(stats).toMatchObject({ claimed: 0, completed: 0, failed: 0, staleTimedOut: 1 });
    const detail = await getLatestDiscoveryRequest(handle.db);
    expect(detail?.request).toMatchObject({
      id: stale.id,
      status: "failed",
      startedAt: staleAt,
      finishedAt: NOW,
      errorMessage: DISCOVERY_REQUEST_STALE_ERROR,
    });

    // A new request can now be queued and completed normally.
    const good = passingFacts({ owner: "fresh", name: "after-stale" });
    fake.searchItems = [good];
    const nextRequest = await requestDiscovery(adminId);
    const nextStats = await runner.run("process-discovery-requests", {});
    expect(nextStats).toMatchObject({ claimed: 1, completed: 1, staleTimedOut: 0 });
    const nextDetail = await getLatestDiscoveryRequest(handle.db);
    expect(nextDetail?.request.id).toBe(nextRequest.id);
    expect(nextDetail?.request.status).toBe("completed");
  }, 60_000);
});
