import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "./client";
import {
  abandonClaim,
  bootstrapAdminRole,
  createAuthSession,
  deleteAuthSession,
  getAuthSession,
  getAuthSessionAndUser,
  getAuthUserByAccount,
  getAuthUserByEmail,
  getAuthUserById,
  InvalidCursorError,
  linkAccount,
  listActiveClaimIssueIds,
  listUserClaims,
  QueryInputError,
  startClaim,
  updateAuthSession,
  upsertGitHubUser,
} from "./queries";
import { claims, issues, sessions, users } from "./schema";
import { openTestDatabase, resetTestData } from "./test-support/database";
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

describe("auth persistence helpers", () => {
  it("upserts a user by GitHub ID, refreshes the login and tombstones collisions", async () => {
    const first = await upsertGitHubUser(handle.db, {
      githubId: "700001",
      login: "Octocat",
      avatarUrl: "https://avatars.githubusercontent.com/u/700001",
      name: "Original",
    });
    expect(first.login).toBe("Octocat");

    const renamed = await upsertGitHubUser(handle.db, {
      githubId: "700001",
      login: "octo-renamed",
      avatarUrl: "https://avatars.githubusercontent.com/u/700001",
    });
    expect(renamed.id).toBe(first.id);
    expect(renamed.login).toBe("octo-renamed");
    // A missing `name` keeps the stored value.
    expect(renamed.name).toBe("Original");

    // A different GitHub account later claims the old login; the previous holder
    // keeps its row but its login is tombstoned.
    const second = await upsertGitHubUser(handle.db, {
      githubId: "700002",
      login: "OCTO-RENAMED",
      avatarUrl: null,
    });
    expect(second.id).not.toBe(first.id);
    expect(second.login).toBe("OCTO-RENAMED");
    const retired = await getAuthUserById(handle.db, { userId: first.id });
    expect(retired?.githubId).toBe("700001");
    expect(retired?.login).toBe(`~renamed:${first.id}`);
  });

  it("returns a banned user unchanged on sign-in", async () => {
    const banned = await createUser(handle, { bannedAt: new Date() });
    const signedIn = await upsertGitHubUser(handle.db, {
      githubId: banned.githubId.toString(),
      login: "fresh-login",
      avatarUrl: null,
    });
    expect(signedIn.id).toBe(banned.id);
    expect(signedIn.login).toBe(banned.login);
    expect(signedIn.bannedAt).not.toBeNull();
  });

  it("looks users up by numeric GitHub account and case-insensitive email", async () => {
    const user = await upsertGitHubUser(handle.db, {
      githubId: "700003",
      login: "lookup-user",
      avatarUrl: null,
    });
    await handle.db.update(users).set({ email: "User@Example.com" });

    await linkAccount(handle.db, {
      provider: "github",
      providerAccountId: "700003",
      userId: user.id,
      type: "oauth",
      scope: "read:user",
    });
    // Re-linking the same account is idempotent.
    await linkAccount(handle.db, {
      provider: "github",
      providerAccountId: "700003",
      userId: user.id,
      type: "oauth",
      scope: "read:user",
    });

    const byAccount = await getAuthUserByAccount(handle.db, {
      provider: "github",
      providerAccountId: "700003",
    });
    expect(byAccount?.id).toBe(user.id);

    const byEmail = await getAuthUserByEmail(handle.db, { email: "user@example.com" });
    expect(byEmail?.id).toBe(user.id);
    expect(await getAuthUserByEmail(handle.db, { email: "missing@example.com" })).toBeNull();
  });

  it("rejects OAuth token fields instead of storing them", async () => {
    const user = await createUser(handle);
    await expect(
      linkAccount(handle.db, {
        provider: "github",
        providerAccountId: "700004",
        userId: user.id,
        type: "oauth",
        scope: "read:user",
        access_token: "gho_never_store_this",
      } as never),
    ).rejects.toBeInstanceOf(QueryInputError);
    expect(
      await getAuthUserByAccount(handle.db, { provider: "github", providerAccountId: "700004" }),
    ).toBeNull();
  });

  it("creates, extends, expires and deletes database sessions", async () => {
    const user = await createUser(handle);
    const token = "opaque-session-token";
    const future = new Date(Date.now() + 60_000);
    await createAuthSession(handle.db, { sessionToken: token, userId: user.id, expires: future });

    expect((await getAuthSession(handle.db, { sessionToken: token }))?.userId).toBe(user.id);
    expect((await getAuthSessionAndUser(handle.db, { sessionToken: token }))?.user.id).toBe(
      user.id,
    );

    const extended = new Date(Date.now() + 120_000);
    const updated = await updateAuthSession(handle.db, { sessionToken: token, expires: extended });
    expect(updated?.expires.getTime()).toBe(extended.getTime());

    // An expired session resolves to signed out even before it is deleted.
    await handle.db
      .update(sessions)
      .set({ expires: new Date(Date.now() - 60_000) })
      .where(eq(sessions.sessionToken, token));
    expect(await getAuthSession(handle.db, { sessionToken: token })).toBeNull();
    expect(await getAuthSessionAndUser(handle.db, { sessionToken: token })).toBeNull();

    const deleted = await deleteAuthSession(handle.db, { sessionToken: token });
    expect(deleted?.sessionToken).toBe(token);
  });

  it("treats a banned user's session as signed out", async () => {
    const user = await createUser(handle);
    await createAuthSession(handle.db, {
      sessionToken: "banned-token",
      userId: user.id,
      expires: new Date(Date.now() + 60_000),
    });
    await handle.db.update(users).set({ bannedAt: new Date() }).where(eq(users.id, user.id));

    expect(await getAuthSessionAndUser(handle.db, { sessionToken: "banned-token" })).toBeNull();
  });

  it("bootstraps the admin role only for non-banned allow-listed GitHub IDs", async () => {
    const candidate = await createUser(handle, { githubId: 710001n });
    const promoted = await bootstrapAdminRole(handle.db, {
      userId: candidate.id,
      adminGithubIds: ["710001", "710002"],
    });
    expect(promoted?.role).toBe("admin");
    expect((await getAuthUserById(handle.db, { userId: candidate.id }))?.role).toBe("admin");

    // Idempotent repeat keeps the admin role.
    const repeated = await bootstrapAdminRole(handle.db, {
      userId: candidate.id,
      adminGithubIds: ["710001"],
    });
    expect(repeated?.role).toBe("admin");

    // A role already granted is not demoted when the allow-list changes.
    const kept = await bootstrapAdminRole(handle.db, {
      userId: candidate.id,
      adminGithubIds: ["710999"],
    });
    expect(kept?.role).toBe("admin");

    // Non-allow-listed users remain unchanged.
    const ordinary = await createUser(handle, { githubId: 710003n, role: "reviewer" });
    const unchanged = await bootstrapAdminRole(handle.db, {
      userId: ordinary.id,
      adminGithubIds: ["710001"],
    });
    expect(unchanged?.role).toBe("reviewer");

    // Banned allow-listed users are never promoted.
    const banned = await createUser(handle, {
      githubId: 710004n,
      bannedAt: new Date("2026-12-19T00:00:00Z"),
    });
    const stillBanned = await bootstrapAdminRole(handle.db, {
      userId: banned.id,
      adminGithubIds: ["710004"],
    });
    expect(stillBanned?.role).toBe("user");
    expect(stillBanned?.bannedAt).not.toBeNull();

    expect(
      await bootstrapAdminRole(handle.db, { userId: crypto.randomUUID(), adminGithubIds: [] }),
    ).toBeNull();
    await expect(
      bootstrapAdminRole(handle.db, {
        userId: ordinary.id,
        adminGithubIds: [710001 as unknown as string],
      }),
    ).rejects.toBeInstanceOf(QueryInputError);
  });
});

describe("claim persistence helpers", () => {
  it("starts a claim with frozen rating/points and is idempotent for an active claim", async () => {
    const user = await createUser(handle);
    const repo = await createRepo(handle);
    const issue = await createIssue(handle, repo.id, { rating: 1200, points: 120 });
    const now = new Date();

    const first = await startClaim(handle.db, {
      userId: user.id,
      issueId: issue.id,
      aiRatingEnabled: false,
      now,
    });
    expect(first.kind).toBe("created");
    if (first.kind !== "created") throw new Error("expected created claim");
    expect(first.claim.ratingAtClaim).toBe(1200);
    expect(first.claim.pointsAtClaim).toBe(120);
    expect(first.claim.difficultyAtClaim).toBeNull();
    expect(first.url).toBe(`https://github.com/${repo.owner}/${repo.name}/issues/${issue.number}`);

    // Repeating the request returns the existing claim unchanged, even if a later
    // claim would carry different points.
    const repeat = await startClaim(handle.db, {
      userId: user.id,
      issueId: issue.id,
      aiRatingEnabled: false,
      now: new Date(now.getTime() + 1_000),
    });
    expect(repeat.kind).toBe("existing");
    if (repeat.kind !== "existing") throw new Error("expected existing claim");
    expect(repeat.claim.id).toBe(first.claim.id);
    expect(repeat.claim.pointsAtClaim).toBe(120);
    expect(repeat.claim.claimedAt.getTime()).toBe(now.getTime());
  });

  it("allows several users to hold active claims on one issue", async () => {
    const repo = await createRepo(handle);
    const issue = await createIssue(handle, repo.id);
    const alice = await createUser(handle);
    const bob = await createUser(handle);
    const now = new Date();

    for (const user of [alice, bob]) {
      const result = await startClaim(handle.db, {
        userId: user.id,
        issueId: issue.id,
        aiRatingEnabled: false,
        now,
      });
      expect(result.kind).toBe("created");
    }
    const active = await handle.db.select().from(claims).where(eq(claims.issueId, issue.id));
    expect(active).toHaveLength(2);
  });

  it("rejects closed issues, unlisted repositories, banned users and unknown targets", async () => {
    const user = await createUser(handle);
    const repo = await createRepo(handle);
    const closed = await createIssue(handle, repo.id, { state: "closed" });
    const now = new Date();
    expect(
      (
        await startClaim(handle.db, {
          userId: user.id,
          issueId: closed.id,
          aiRatingEnabled: false,
          now,
        })
      ).kind,
    ).toBe("closed");

    const hiddenRepo = await createRepo(handle, { status: "hidden", listedAt: null });
    const hiddenIssue = await createIssue(handle, hiddenRepo.id);
    expect(
      (
        await startClaim(handle.db, {
          userId: user.id,
          issueId: hiddenIssue.id,
          aiRatingEnabled: false,
          now,
        })
      ).kind,
    ).toBe("repo_unlisted");

    const banned = await createUser(handle, { bannedAt: new Date() });
    const open = await createIssue(handle, repo.id);
    expect(
      (
        await startClaim(handle.db, {
          userId: banned.id,
          issueId: open.id,
          aiRatingEnabled: false,
          now,
        })
      ).kind,
    ).toBe("banned");
    expect(
      (
        await startClaim(handle.db, {
          userId: "00000000-0000-4000-8000-000000000000",
          issueId: open.id,
          aiRatingEnabled: false,
          now,
        })
      ).kind,
    ).toBe("user_not_found");
  });

  it("applies the AI rating gate and the 24h provisional grace period", async () => {
    const user = await createUser(handle);
    const repo = await createRepo(handle);
    const now = new Date();
    const fresh = await createIssue(handle, repo.id, { ratingSource: "heuristic" });

    // With AI enabled, a fresh heuristic rating is provisional.
    expect(
      (
        await startClaim(handle.db, {
          userId: user.id,
          issueId: fresh.id,
          aiRatingEnabled: true,
          now,
        })
      ).kind,
    ).toBe("rating_in_progress");

    // An AI or manual rating is final immediately.
    const aiIssue = await createIssue(handle, repo.id, { ratingSource: "ai" });
    expect(
      (
        await startClaim(handle.db, {
          userId: user.id,
          issueId: aiIssue.id,
          aiRatingEnabled: true,
          now,
        })
      ).kind,
    ).toBe("created");

    // A heuristic issue first synced more than 24h ago is claimable despite AI being on.
    const old = await createIssue(handle, repo.id, {
      ratingSource: "label",
      createdAt: new Date(now.getTime() - 25 * 3_600_000),
    });
    expect(
      (
        await startClaim(handle.db, {
          userId: user.id,
          issueId: old.id,
          aiRatingEnabled: true,
          now,
        })
      ).kind,
    ).toBe("created");
  });

  it("enforces the 5-active-claim limit race-safely under concurrent starts", async () => {
    const user = await createUser(handle);
    const repo = await createRepo(handle);
    const now = new Date();
    for (let index = 0; index < 4; index += 1) {
      const issue = await createIssue(handle, repo.id);
      const result = await startClaim(handle.db, {
        userId: user.id,
        issueId: issue.id,
        aiRatingEnabled: false,
        now,
      });
      expect(result.kind).toBe("created");
    }

    const issueA = await createIssue(handle, repo.id);
    const issueB = await createIssue(handle, repo.id);
    const outcomes = await Promise.all([
      startClaim(handle.db, { userId: user.id, issueId: issueA.id, aiRatingEnabled: false, now }),
      startClaim(handle.db, { userId: user.id, issueId: issueB.id, aiRatingEnabled: false, now }),
    ]);
    const kinds = outcomes.map((outcome) => outcome.kind).sort();
    expect(kinds).toEqual(["created", "limit_reached"]);

    const activeIds = await listActiveClaimIssueIds(handle.db, { userId: user.id });
    expect(activeIds).toHaveLength(5);
    expect([...activeIds].sort()).toEqual(activeIds);
  });

  it("abandons idempotently and reactivates with freshly frozen rating/points", async () => {
    const user = await createUser(handle);
    const repo = await createRepo(handle);
    const issue = await createIssue(handle, repo.id, { rating: 1200, points: 120 });
    const now = new Date();

    const started = await startClaim(handle.db, {
      userId: user.id,
      issueId: issue.id,
      aiRatingEnabled: false,
      now,
    });
    expect(started.kind).toBe("created");

    const abandoned = await abandonClaim(handle.db, { userId: user.id, issueId: issue.id });
    expect(abandoned.kind).toBe("abandoned");
    const again = await abandonClaim(handle.db, { userId: user.id, issueId: issue.id });
    expect(again.kind).toBe("already_abandoned");
    expect(await listActiveClaimIssueIds(handle.db, { userId: user.id })).toEqual([]);

    // Re-rating the issue before re-claiming freezes the new values on reactivation.
    await handle.db
      .update(issues)
      .set({ rating: 1600, points: 160, ratingSource: "manual" })
      .where(eq(issues.id, issue.id));
    const later = new Date(now.getTime() + 60_000);
    const reactivated = await startClaim(handle.db, {
      userId: user.id,
      issueId: issue.id,
      aiRatingEnabled: false,
      now: later,
    });
    expect(reactivated.kind).toBe("reactivated");
    if (reactivated.kind !== "reactivated") throw new Error("expected reactivated claim");
    expect(reactivated.claim.id).toBe((started as { claim: { id: string } }).claim.id);
    expect(reactivated.claim.ratingAtClaim).toBe(1600);
    expect(reactivated.claim.pointsAtClaim).toBe(160);
    expect(reactivated.claim.claimedAt.getTime()).toBe(later.getTime());
  });

  it("never overwrites merged or rejected claims", async () => {
    const user = await createUser(handle);
    const repo = await createRepo(handle);
    const issue = await createIssue(handle, repo.id);
    const now = new Date();
    const started = await startClaim(handle.db, {
      userId: user.id,
      issueId: issue.id,
      aiRatingEnabled: false,
      now,
    });
    if (started.kind !== "created") throw new Error("expected created claim");

    await handle.db
      .update(claims)
      .set({ status: "merged", resolvedPrNodeId: "PR_kwDOExample" })
      .where(eq(claims.id, started.claim.id));

    expect(
      (
        await startClaim(handle.db, {
          userId: user.id,
          issueId: issue.id,
          aiRatingEnabled: false,
          now,
        })
      ).kind,
    ).toBe("duplicate_inactive");
    expect((await abandonClaim(handle.db, { userId: user.id, issueId: issue.id })).kind).toBe(
      "conflict",
    );
  });

  it("lists a user's claims newest first with keyset pagination and status filter", async () => {
    const user = await createUser(handle);
    const other = await createUser(handle);
    const repo = await createRepo(handle);
    const issues3 = await Promise.all([
      createIssue(handle, repo.id, { number: 1, title: "First issue" }),
      createIssue(handle, repo.id, { number: 2, title: "Second issue" }),
      createIssue(handle, repo.id, { number: 3, title: "Third issue" }),
    ]);
    const base = new Date("2026-12-10T10:00:00.000Z");
    const claimIds: string[] = [];
    for (let index = 0; index < issues3.length; index += 1) {
      const issue = issues3[index];
      if (issue === undefined) throw new Error("missing issue");
      const started = await startClaim(handle.db, {
        userId: user.id,
        issueId: issue.id,
        aiRatingEnabled: false,
        now: new Date(base.getTime() + index * 60_000),
      });
      if (started.kind !== "created") throw new Error("expected created claim");
      claimIds.push(started.claim.id);
    }
    const otherIssue = await createIssue(handle, repo.id, { number: 4, title: "Other claim" });
    await startClaim(handle.db, {
      userId: other.id,
      issueId: otherIssue.id,
      aiRatingEnabled: false,
      now: base,
    });

    const first = await listUserClaims(handle.db, { userId: user.id, limit: 2 });
    expect(first.items.map((item) => item.id)).toEqual([claimIds[2], claimIds[1]]);
    expect(first.items[0]).toMatchObject({
      status: "active",
      statusReason: null,
      issueNumber: 3,
      issueTitle: "Third issue",
      issueState: "open",
      pointsAtClaim: 120,
      ratingAtClaim: 1200,
      resolvedPrNodeId: null,
      resolvedPrUrl: null,
      resolvedPrNumber: null,
      repoFullName: `${repo.owner}/${repo.name}`,
      issueUrl: `https://github.com/${repo.owner}/${repo.name}/issues/3`,
    });
    expect(first.nextCursor).not.toBeNull();

    const second = await listUserClaims(handle.db, {
      userId: user.id,
      limit: 2,
      cursor: first.nextCursor ?? undefined,
    });
    expect(second.items.map((item) => item.id)).toEqual([claimIds[0]]);
    expect(second.nextCursor).toBeNull();

    // Status filter excludes other statuses; the other user's claim never leaks in.
    await abandonClaim(handle.db, { userId: user.id, issueId: issues3[0]?.id ?? "" });
    const activeOnly = await listUserClaims(handle.db, { userId: user.id, status: "active" });
    expect(activeOnly.items.map((item) => item.id)).toEqual([claimIds[2], claimIds[1]]);
    const abandonedOnly = await listUserClaims(handle.db, { userId: user.id, status: "abandoned" });
    expect(abandonedOnly.items.map((item) => item.id)).toEqual([claimIds[0]]);
    expect((await listUserClaims(handle.db, { userId: user.id, status: "merged" })).items).toEqual(
      [],
    );

    await expect(
      listUserClaims(handle.db, { userId: user.id, cursor: "not-a-cursor" }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
    await expect(listUserClaims(handle.db, { userId: "not-a-uuid" })).rejects.toBeInstanceOf(
      QueryInputError,
    );
  });
});
