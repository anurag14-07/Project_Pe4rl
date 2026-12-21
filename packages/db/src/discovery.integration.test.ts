import { eq } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "./client";
import {
  approveRepo,
  claimDiscoveryRequest,
  completeDiscoveryRequest,
  createOrGetDiscoveryRequest,
  DISCOVERY_QUEUED_CHANNEL,
  DISCOVERY_REQUEST_STALE_ERROR,
  type DiscoveryCandidateInput,
  expireStaleDiscoveryRequests,
  failDiscoveryRequest,
  getLatestDiscoveryRequest,
  QueryInputError,
  requeueDiscoveryRequest,
} from "./queries";
import { repoDiscoveryRequestItems, repoDiscoveryRequests, repos } from "./schema";
import {
  openTestDatabase,
  resetTestData,
  resolveSafeTestDatabaseUrl,
} from "./test-support/database";
import { createRepo, createUser } from "./test-support/fixtures";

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

const NOW = new Date("2026-12-19T12:00:00.000Z");
const LATER = new Date("2026-12-19T12:00:30.000Z");
const EARLIER = new Date("2026-12-19T11:00:00.000Z");

async function createAdmin(): Promise<{ id: string }> {
  return createUser(handle, {
    role: "admin",
    login: `admin-${crypto.randomUUID().slice(0, 8)}`,
  });
}

function candidate(overrides: Partial<DiscoveryCandidateInput> = {}): DiscoveryCandidateInput {
  const suffix = overrides.githubId ?? String(500001 + Math.floor(Math.random() * 1_000_000));
  const owner = overrides.owner ?? "fresh";
  const name = overrides.name ?? `repo-${suffix}`;
  return {
    githubId: suffix,
    nodeId: overrides.nodeId ?? `R_discover_${suffix}`,
    owner,
    name,
    fullName: overrides.fullName ?? `${owner}/${name}`,
    description: "Fresh discovery candidate",
    primaryLanguage: "TypeScript",
    topics: ["good-first-issue"],
    licenseSpdx: "MIT",
    stars: 250,
    forks: 25,
    openIssuesCount: 9,
    pushedAt: new Date("2026-12-10T00:00:00.000Z"),
    githubCreatedAt: new Date("2023-05-01T00:00:00.000Z"),
    defaultBranch: "main",
    isArchived: false,
    isFork: false,
    discoveryEvidence: {
      source: "search",
      query: "topic:good-first-issue stars:>=5",
      page: 1,
      perPage: 100,
      foundAt: NOW.toISOString(),
    },
    qualityGateStatus: "pass",
    ...overrides,
  };
}

describe("createOrGetDiscoveryRequest", () => {
  it("rejects missing, non-admin, and banned actors", async () => {
    const admin = await createAdmin();
    const user = await createUser(handle);
    const banned = await createUser(handle, { role: "admin", bannedAt: NOW });

    expect(
      await createOrGetDiscoveryRequest(handle.db, {
        actorId: "00000000-0000-4000-8000-000000000000",
        now: NOW,
      }),
    ).toEqual({ kind: "actor_not_found" });
    expect(await createOrGetDiscoveryRequest(handle.db, { actorId: user.id, now: NOW })).toEqual({
      kind: "actor_forbidden",
    });
    expect(await createOrGetDiscoveryRequest(handle.db, { actorId: banned.id, now: NOW })).toEqual({
      kind: "actor_forbidden",
    });
    expect(
      await createOrGetDiscoveryRequest(handle.db, { actorId: admin.id, now: NOW }),
    ).toMatchObject({ kind: "created" });

    const rows = await handle.db.select().from(repoDiscoveryRequests);
    expect(rows).toHaveLength(1);
  });

  it("creates a queued request with bounded limit and reuses the active one", async () => {
    const admin = await createAdmin();
    const otherAdmin = await createAdmin();

    const created = await createOrGetDiscoveryRequest(handle.db, {
      actorId: admin.id,
      now: NOW,
      resultLimit: 7,
    });
    if (created.kind !== "created") throw new Error(`Unexpected kind ${created.kind}`);
    expect(created.request).toMatchObject({
      requestedBy: admin.id,
      status: "queued",
      requestedAt: NOW,
      startedAt: null,
      finishedAt: null,
      resultLimit: 7,
      stats: {},
      errorMessage: null,
      createdAt: NOW,
    });

    const second = await createOrGetDiscoveryRequest(handle.db, {
      actorId: admin.id,
      now: LATER,
    });
    expect(second).toEqual({ kind: "existing", request: created.request });

    const other = await createOrGetDiscoveryRequest(handle.db, {
      actorId: otherAdmin.id,
      now: LATER,
      resultLimit: 50,
    });
    expect(other).toEqual({ kind: "existing", request: created.request });

    expect(await handle.db.select().from(repoDiscoveryRequests)).toHaveLength(1);
  });

  it("defaults resultLimit to 50 and rejects out-of-range or malformed input", async () => {
    const admin = await createAdmin();
    const created = await createOrGetDiscoveryRequest(handle.db, {
      actorId: admin.id,
      now: NOW,
    });
    if (created.kind !== "created") throw new Error(`Unexpected kind ${created.kind}`);
    expect(created.request.resultLimit).toBe(50);

    await expect(
      createOrGetDiscoveryRequest(handle.db, { actorId: admin.id, now: NOW, resultLimit: 0 }),
    ).rejects.toBeInstanceOf(QueryInputError);
    await expect(
      createOrGetDiscoveryRequest(handle.db, { actorId: admin.id, now: NOW, resultLimit: 51 }),
    ).rejects.toBeInstanceOf(QueryInputError);
    await expect(
      createOrGetDiscoveryRequest(handle.db, { actorId: "not-a-uuid", now: NOW }),
    ).rejects.toBeInstanceOf(QueryInputError);
    await expect(
      createOrGetDiscoveryRequest(handle.db, {
        actorId: admin.id,
        now: new Date(Number.NaN),
      }),
    ).rejects.toBeInstanceOf(QueryInputError);
  });

  it("concurrent requests converge on one active row", async () => {
    const [firstAdmin, secondAdmin] = await Promise.all([createAdmin(), createAdmin()]);
    const results = await Promise.all([
      createOrGetDiscoveryRequest(handle.db, { actorId: firstAdmin.id, now: NOW }),
      createOrGetDiscoveryRequest(handle.db, { actorId: secondAdmin.id, now: LATER }),
    ]);
    const kinds = results.map((result) => result.kind).sort();
    expect(kinds).toEqual(["created", "existing"]);
    const ids = new Set(
      results.map((result) => ("request" in result ? result.request.id : "missing")),
    );
    expect(ids.size).toBe(1);
    expect(await handle.db.select().from(repoDiscoveryRequests)).toHaveLength(1);
  });
});

describe("getLatestDiscoveryRequest", () => {
  it("returns null before any request exists", async () => {
    expect(await getLatestDiscoveryRequest(handle.db)).toBeNull();
  });

  it("returns the latest request with items in position order and mapped repos", async () => {
    const admin = await createAdmin();
    const first = await createOrGetDiscoveryRequest(handle.db, { actorId: admin.id, now: NOW });
    if (first.kind !== "created") throw new Error("Expected created request");
    const claimed = await claimDiscoveryRequest(handle.db, { now: NOW });
    if (claimed.kind !== "claimed") throw new Error("Expected claimed request");
    const firstCandidate = candidate({ githubId: "510001", owner: "alpha", name: "one" });
    const secondCandidate = candidate({ githubId: "510002", owner: "beta", name: "two" });
    const completed = await completeDiscoveryRequest(handle.db, {
      requestId: claimed.request.id,
      candidates: [firstCandidate, secondCandidate],
      stats: { limit: 50, queries: 6 },
      now: LATER,
    });
    expect(completed.kind).toBe("completed");

    const detail = await getLatestDiscoveryRequest(handle.db);
    expect(detail).not.toBeNull();
    expect(detail?.request).toMatchObject({
      id: first.request.id,
      status: "completed",
      startedAt: NOW,
      finishedAt: LATER,
      stats: { limit: 50, queries: 6, stored: 2 },
      errorMessage: null,
    });
    expect(
      detail?.items.map((item) => ({ position: item.position, fullName: item.repo.fullName })),
    ).toEqual([
      { position: 1, fullName: "alpha/one" },
      { position: 2, fullName: "beta/two" },
    ]);
    expect(detail?.items[0]?.repo).toMatchObject({
      githubId: "510001",
      nodeId: "R_discover_510001",
      status: "hidden",
      reviewState: "pending",
      qualityGateStatus: "pass",
      stars: 250,
      forks: 25,
      openIssuesCount: 9,
      licenseSpdx: "MIT",
      primaryLanguage: "TypeScript",
      topics: ["good-first-issue"],
      pushedAt: new Date("2026-12-10T00:00:00.000Z"),
      githubCreatedAt: new Date("2023-05-01T00:00:00.000Z"),
      discoveryEvidence: firstCandidate.discoveryEvidence,
    });

    // A newer request becomes the latest, even while still queued.
    const newer = await createOrGetDiscoveryRequest(handle.db, {
      actorId: admin.id,
      now: new Date("2026-12-19T13:00:00.000Z"),
    });
    if (newer.kind !== "created") throw new Error("Expected a new request after completion");
    const latest = await getLatestDiscoveryRequest(handle.db);
    expect(latest?.request.id).toBe(newer.request.id);
    expect(latest?.items).toEqual([]);
  });
});

describe("claimDiscoveryRequest", () => {
  it("returns none when no queued request exists and validates input", async () => {
    expect(await claimDiscoveryRequest(handle.db, { now: NOW })).toEqual({ kind: "none" });
    await expect(
      claimDiscoveryRequest(handle.db, { now: new Date(Number.NaN) }),
    ).rejects.toBeInstanceOf(QueryInputError);
  });

  it("claims the oldest queued request once and marks it running", async () => {
    const admin = await createAdmin();
    const created = await createOrGetDiscoveryRequest(handle.db, { actorId: admin.id, now: NOW });
    if (created.kind !== "created") throw new Error("Expected created request");

    const results = await Promise.all([
      claimDiscoveryRequest(handle.db, { now: LATER }),
      claimDiscoveryRequest(handle.db, { now: LATER }),
    ]);
    const claimed = results.filter((result) => result.kind === "claimed");
    expect(claimed).toHaveLength(1);
    expect(results.filter((result) => result.kind === "none")).toHaveLength(1);
    if (claimed[0]?.kind !== "claimed") throw new Error("Expected claimed result");
    expect(claimed[0].request).toMatchObject({
      id: created.request.id,
      status: "running",
      startedAt: LATER,
      finishedAt: null,
      errorMessage: null,
    });

    expect(await claimDiscoveryRequest(handle.db, { now: LATER })).toEqual({ kind: "none" });
    const detail = await getLatestDiscoveryRequest(handle.db);
    expect(detail?.request.status).toBe("running");
  });
});

describe("completeDiscoveryRequest", () => {
  it("inserts pending+hidden repos, positions items, stores final stats, and is idempotent", async () => {
    const admin = await createAdmin();
    const created = await createOrGetDiscoveryRequest(handle.db, { actorId: admin.id, now: NOW });
    if (created.kind !== "created") throw new Error("Expected created request");
    await claimDiscoveryRequest(handle.db, { now: NOW });

    const candidates = [
      candidate({ githubId: "520001", owner: "one", name: "first" }),
      candidate({
        githubId: "520002",
        owner: "two",
        name: "second",
        stars: 99,
        licenseSpdx: "Apache-2.0",
        topics: [],
        qualityGateStatus: "pass",
        discoveryEvidence: { source: "search", query: "label:help-wanted", page: 2, perPage: 100 },
      }),
    ];
    const completed = await completeDiscoveryRequest(handle.db, {
      requestId: created.request.id,
      candidates,
      stats: {
        limit: 50,
        queries: 6,
        candidatesFound: 10,
        rejected: 3,
        skippedExisting: 5,
        selected: 2,
        stored: 99,
      },
      now: LATER,
    });
    expect(completed).toMatchObject({ kind: "completed", stored: 2 });
    if (completed.kind !== "completed") throw new Error("Expected completed result");
    expect(completed.request).toMatchObject({
      status: "completed",
      startedAt: NOW,
      finishedAt: LATER,
      errorMessage: null,
      stats: {
        limit: 50,
        queries: 6,
        candidatesFound: 10,
        rejected: 3,
        skippedExisting: 5,
        selected: 2,
        stored: 2,
      },
    });

    const reposRows = await handle.db.select().from(repos);
    expect(reposRows).toHaveLength(2);
    const detail = await getLatestDiscoveryRequest(handle.db);
    expect(detail?.items.map((item) => item.repo.fullName)).toEqual(["one/first", "two/second"]);
    expect(detail?.items[1]?.repo).toMatchObject({
      stars: 99,
      licenseSpdx: "Apache-2.0",
      topics: [],
      discoveryEvidence: candidates[1]?.discoveryEvidence,
    });

    const itemsBefore = await handle.db.select().from(repoDiscoveryRequestItems);
    const rerun = await completeDiscoveryRequest(handle.db, {
      requestId: created.request.id,
      candidates: [candidate({ githubId: "520003", owner: "three", name: "third" })],
      stats: { changed: true },
      now: LATER,
    });
    expect(rerun).toEqual({ kind: "skipped", reason: "not_running" });
    expect(await handle.db.select().from(repoDiscoveryRequestItems)).toEqual(itemsBefore);
    expect(await handle.db.select().from(repos)).toHaveLength(2);
    expect((await getLatestDiscoveryRequest(handle.db))?.request.stats).toEqual({
      limit: 50,
      queries: 6,
      candidatesFound: 10,
      rejected: 3,
      skippedExisting: 5,
      selected: 2,
      stored: 2,
    });
  });

  it("skips existing repos without touching them and caps at result_limit", async () => {
    const admin = await createAdmin();
    const existing = await createRepo(handle, {
      githubId: 530001n,
      nodeId: "R_existing_530001",
      owner: "already",
      name: "listed",
      fullName: "already/listed",
      status: "listed",
      reviewState: "approved",
      approvedAt: NOW,
      listedAt: NOW,
    });
    const created = await createOrGetDiscoveryRequest(handle.db, {
      actorId: admin.id,
      now: NOW,
      resultLimit: 2,
    });
    if (created.kind !== "created") throw new Error("Expected created request");
    await claimDiscoveryRequest(handle.db, { now: NOW });

    const completed = await completeDiscoveryRequest(handle.db, {
      requestId: created.request.id,
      candidates: [
        candidate({
          githubId: "530001",
          nodeId: "R_replacement",
          owner: "already",
          name: "listed",
          fullName: "already/listed",
        }),
        candidate({ githubId: "530002", owner: "fresh", name: "first" }),
        candidate({ githubId: "530003", owner: "fresh", name: "second" }),
        candidate({ githubId: "530004", owner: "fresh", name: "capped" }),
      ],
      stats: { selected: 4 },
      now: LATER,
    });
    if (completed.kind !== "completed") throw new Error("Expected completed result");
    expect(completed.stored).toBe(2);
    expect(completed.request.stats).toEqual({ selected: 4, stored: 2 });

    const detail = await getLatestDiscoveryRequest(handle.db);
    expect(detail?.items.map((item) => item.repo.fullName)).toEqual([
      "fresh/first",
      "fresh/second",
    ]);
    expect(detail?.items.map((item) => item.position)).toEqual([1, 2]);

    const [existingAfter] = await handle.db.select().from(repos).where(eqGithubId(530001));
    expect(existingAfter).toEqual(existing);
    const all = await handle.db.select().from(repos);
    expect(all.map((row) => row.githubId.toString()).sort()).toEqual([
      "530001",
      "530002",
      "530003",
    ]);
  });

  it("returns not_found, rejects non-running requests, and validates candidates", async () => {
    const admin = await createAdmin();
    expect(
      await completeDiscoveryRequest(handle.db, {
        requestId: "00000000-0000-4000-8000-000000000000",
        candidates: [],
        stats: {},
        now: LATER,
      }),
    ).toEqual({ kind: "not_found" });

    const created = await createOrGetDiscoveryRequest(handle.db, { actorId: admin.id, now: NOW });
    if (created.kind !== "created") throw new Error("Expected created request");
    expect(
      await completeDiscoveryRequest(handle.db, {
        requestId: created.request.id,
        candidates: [],
        stats: {},
        now: LATER,
      }),
    ).toEqual({ kind: "skipped", reason: "not_running" });

    await claimDiscoveryRequest(handle.db, { now: NOW });
    const badInputs = [
      candidate({ githubId: "-1" }),
      candidate({ githubId: "abc" }),
      candidate({ stars: -1 }),
      candidate({
        qualityGateStatus: "pass",
        unexpected: true,
      } as unknown as Partial<DiscoveryCandidateInput>),
    ];
    for (const bad of badInputs) {
      await expect(
        completeDiscoveryRequest(handle.db, {
          requestId: created.request.id,
          candidates: [bad],
          stats: {},
          now: LATER,
        }),
      ).rejects.toBeInstanceOf(QueryInputError);
    }
    const detail = await getLatestDiscoveryRequest(handle.db);
    expect(detail?.request.status).toBe("running");
    expect(await handle.db.select().from(repos)).toEqual([]);
  });

  it("approved discovered candidates continue through the existing review outbox", async () => {
    const admin = await createAdmin();
    const created = await createOrGetDiscoveryRequest(handle.db, { actorId: admin.id, now: NOW });
    if (created.kind !== "created") throw new Error("Expected created request");
    await claimDiscoveryRequest(handle.db, { now: NOW });
    await completeDiscoveryRequest(handle.db, {
      requestId: created.request.id,
      candidates: [candidate({ githubId: "540001", owner: "approve", name: "me" })],
      stats: {},
      now: LATER,
    });
    const detail = await getLatestDiscoveryRequest(handle.db);
    const item = detail?.items[0];
    if (item === undefined) throw new Error("Expected item");
    const approved = await approveRepo(handle.db, {
      repoId: item.repo.id,
      actorId: admin.id,
      now: LATER,
    });
    expect(approved.kind).toBe("approved");
    if (approved.kind !== "approved") throw new Error("Expected approval");
    expect(approved.repo).toMatchObject({ status: "listed", reviewState: "approved" });
    expect(approved.outboxQueued).toBe(true);
  });
});

describe("fail, requeue, and expire", () => {
  it("fails a running request with a scrubbed and bounded error message", async () => {
    const admin = await createAdmin();
    const created = await createOrGetDiscoveryRequest(handle.db, { actorId: admin.id, now: NOW });
    if (created.kind !== "created") throw new Error("Expected created request");
    await claimDiscoveryRequest(handle.db, { now: NOW });

    expect(
      await failDiscoveryRequest(handle.db, {
        requestId: "00000000-0000-4000-8000-000000000000",
        errorMessage: "boom",
        now: LATER,
      }),
    ).toEqual({ kind: "not_found" });

    const secret =
      "failed postgres://admin:supersecret@db.example.com/osquest token ghp_abcdef123456 email dev@example.com";
    const failed = await failDiscoveryRequest(handle.db, {
      requestId: created.request.id,
      errorMessage: `${secret} ${"x".repeat(3000)}`,
      stats: { candidatesFound: 4 },
      now: LATER,
    });
    if (failed.kind !== "failed") throw new Error(`Unexpected kind ${failed.kind}`);
    expect(failed.request).toMatchObject({
      status: "failed",
      startedAt: NOW,
      finishedAt: LATER,
      stats: { candidatesFound: 4 },
    });
    expect(failed.request.errorMessage).not.toBeNull();
    expect(failed.request.errorMessage).not.toContain("supersecret");
    expect(failed.request.errorMessage).not.toContain("ghp_abcdef123456");
    expect(failed.request.errorMessage).not.toContain("dev@example.com");
    expect(failed.request.errorMessage).toContain("[redacted-db-url]");
    expect(failed.request.errorMessage?.length).toBeLessThanOrEqual(1000);

    expect(
      await failDiscoveryRequest(handle.db, {
        requestId: created.request.id,
        errorMessage: "again",
        now: LATER,
      }),
    ).toEqual({ kind: "skipped", reason: "not_running" });

    // A failed request no longer blocks a new queued request.
    const next = await createOrGetDiscoveryRequest(handle.db, { actorId: admin.id, now: LATER });
    expect(next.kind).toBe("created");
  });

  it("preserves stats on fail when none are provided and skips queued requests", async () => {
    const admin = await createAdmin();
    const created = await createOrGetDiscoveryRequest(handle.db, { actorId: admin.id, now: NOW });
    if (created.kind !== "created") throw new Error("Expected created request");
    expect(
      await failDiscoveryRequest(handle.db, {
        requestId: created.request.id,
        errorMessage: "not started",
        now: LATER,
      }),
    ).toEqual({ kind: "skipped", reason: "not_running" });

    await claimDiscoveryRequest(handle.db, { now: NOW });
    const first = await failDiscoveryRequest(handle.db, {
      requestId: created.request.id,
      errorMessage: "first failure",
      stats: { attempts: 1 },
      now: LATER,
    });
    expect(first.kind).toBe("failed");
    const secondDetail = await getLatestDiscoveryRequest(handle.db);
    expect(secondDetail?.request.stats).toEqual({ attempts: 1 });
  });

  it("requeues a running request so it can be claimed and completed again", async () => {
    const admin = await createAdmin();
    const created = await createOrGetDiscoveryRequest(handle.db, { actorId: admin.id, now: NOW });
    if (created.kind !== "created") throw new Error("Expected created request");
    expect(
      await requeueDiscoveryRequest(handle.db, {
        requestId: created.request.id,
        now: LATER,
      }),
    ).toEqual({ kind: "skipped", reason: "not_running" });
    await claimDiscoveryRequest(handle.db, { now: NOW });

    const requeued = await requeueDiscoveryRequest(handle.db, {
      requestId: created.request.id,
      now: LATER,
    });
    if (requeued.kind !== "requeued") throw new Error(`Unexpected kind ${requeued.kind}`);
    expect(requeued.request).toMatchObject({
      status: "queued",
      startedAt: null,
      finishedAt: null,
      errorMessage: null,
    });

    const reclaimed = await claimDiscoveryRequest(handle.db, { now: LATER });
    if (reclaimed.kind !== "claimed") throw new Error("Expected re-claimed request");
    expect(reclaimed.request.startedAt).toEqual(LATER);
    const completed = await completeDiscoveryRequest(handle.db, {
      requestId: created.request.id,
      candidates: [candidate({ githubId: "550001" })],
      stats: {},
      now: LATER,
    });
    expect(completed).toMatchObject({ kind: "completed", stored: 1 });
    expect(
      await requeueDiscoveryRequest(handle.db, {
        requestId: created.request.id,
        now: LATER,
      }),
    ).toEqual({ kind: "skipped", reason: "not_running" });
    expect(
      await requeueDiscoveryRequest(handle.db, {
        requestId: "00000000-0000-4000-8000-000000000000",
        now: LATER,
      }),
    ).toEqual({ kind: "not_found" });
  });

  it("expires only stale running requests and is idempotent", async () => {
    const admin = await createAdmin();

    // Stale running request.
    const stale = await createOrGetDiscoveryRequest(handle.db, { actorId: admin.id, now: EARLIER });
    if (stale.kind !== "created") throw new Error("Expected created request");
    await claimDiscoveryRequest(handle.db, { now: EARLIER });

    const staleBefore = new Date(NOW.getTime() - 30 * 60_000);
    const expired = await expireStaleDiscoveryRequests(handle.db, { now: NOW, staleBefore });
    expect(expired).toEqual({ expired: 1, requestIds: [stale.request.id] });

    const after = await getLatestDiscoveryRequest(handle.db);
    expect(after?.request).toMatchObject({
      status: "failed",
      startedAt: EARLIER,
      finishedAt: NOW,
      errorMessage: DISCOVERY_REQUEST_STALE_ERROR,
    });

    // Fresh running request (started after staleBefore) and queued requests stay untouched.
    const fresh = await createOrGetDiscoveryRequest(handle.db, {
      actorId: admin.id,
      now: new Date("2026-12-19T11:50:00.000Z"),
    });
    if (fresh.kind !== "created") throw new Error("Expected fresh request");
    await claimDiscoveryRequest(handle.db, { now: new Date("2026-12-19T11:55:00.000Z") });
    expect(await expireStaleDiscoveryRequests(handle.db, { now: LATER, staleBefore })).toEqual({
      expired: 0,
      requestIds: [],
    });
    const freshDetail = await getLatestDiscoveryRequest(handle.db);
    expect(freshDetail?.request.status).toBe("running");

    await expect(
      expireStaleDiscoveryRequests(handle.db, { now: NOW, staleBefore: new Date(Number.NaN) }),
    ).rejects.toBeInstanceOf(QueryInputError);
  });
});

// Local helper to keep drizzle imports minimal in this file.
function eqGithubId(value: number) {
  return eq(repos.githubId, BigInt(value));
}

describe("repo discovery notification trigger", () => {
  it("notifies on a queued insert and stays quiet on a requeue", async () => {
    const admin = await createAdmin();
    const listener = new Client({ connectionString: resolveSafeTestDatabaseUrl() });
    await listener.connect();
    const payloads: string[] = [];
    listener.on("notification", (message) => {
      if (message.channel === DISCOVERY_QUEUED_CHANNEL && message.payload !== undefined) {
        payloads.push(message.payload);
      }
    });
    try {
      await listener.query(`LISTEN ${DISCOVERY_QUEUED_CHANNEL}`);
      const created = await createOrGetDiscoveryRequest(handle.db, {
        actorId: admin.id,
        now: NOW,
      });
      if (created.kind !== "created") throw new Error("Expected created request");

      await waitForNotifications(() => payloads.length === 1);
      expect(payloads).toEqual([created.request.id]);

      await claimDiscoveryRequest(handle.db, { now: NOW });
      const requeued = await requeueDiscoveryRequest(handle.db, {
        requestId: created.request.id,
        now: LATER,
      });
      expect(requeued.kind).toBe("requeued");
      await sleep(200);
      expect(payloads).toEqual([created.request.id]);
    } finally {
      await listener.end();
    }
  });

  it("keeps the trigger function executable by runtime roles only", async () => {
    const privileges = await handle.pool.query<{
      web_exec: boolean;
      worker_exec: boolean;
      public_exec: boolean;
    }>(
      `SELECT
         has_function_privilege('osquest_web', 'public.notify_repo_discovery_request_queued()', 'EXECUTE') AS web_exec,
         has_function_privilege('osquest_worker', 'public.notify_repo_discovery_request_queued()', 'EXECUTE') AS worker_exec,
         EXISTS (
           SELECT 1
           FROM pg_proc p
           CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) AS acl
           WHERE p.proname = 'notify_repo_discovery_request_queued'
             AND p.pronamespace = 'public'::regnamespace
             AND acl.grantee = 0
             AND acl.privilege_type = 'EXECUTE'
         ) AS public_exec`,
    );
    expect(privileges.rows).toEqual([{ web_exec: true, worker_exec: true, public_exec: false }]);
  });
});

async function waitForNotifications(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error("Timed out waiting for discovery notification");
    }
    await sleep(20);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
