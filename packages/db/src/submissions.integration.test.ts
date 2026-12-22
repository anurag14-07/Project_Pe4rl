import { evaluateSubmissionGates, submissionRepoFactsSchema } from "@osquest/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "./client";
import {
  approveSubmission,
  banUser,
  claimSubmissionChecks,
  completeSubmissionCheck,
  createSubmission,
  ensureWelcomeNotification,
  failSubmissionCheck,
  getSubmissionCounts,
  getSubmissionForReview,
  getSubmissionStatusForUser,
  listAbuseFlaggedUsers,
  listAdminMessages,
  listFailedJobRuns,
  listLatestJobRuns,
  listSubmissionQueue,
  listUserSubmissions,
  rejectSubmission,
  sendAdminMessage,
  setUserRole,
  unbanUser,
} from "./queries";
import {
  adminMessages,
  auditLog,
  jobRuns,
  repoIngestionQueue,
  repos,
  submissions,
  userNotifications,
  users,
} from "./schema";
import { openTestDatabase, resetTestData } from "./test-support/database";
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
const PITCH =
  "A carefully written pitch about a repository that helps newcomers contribute safely.";
const PROJECT_NAME = "Octo Tool";
const WANTED_SUPPORT = "More newcomer issues and help triaging pull requests.";
const DECISION_MESSAGE = "Selected for the curated network; welcome aboard.";

function makeFacts(overrides: Record<string, unknown> = {}) {
  return submissionRepoFactsSchema.parse({
    githubId: "42424242",
    nodeId: "R_kgDO42",
    fullName: "octocat/tool",
    description: "A useful tool",
    primaryLanguage: "TypeScript",
    topics: ["cli"],
    licenseSpdx: "MIT",
    stars: 123,
    forks: 4,
    openIssuesCount: 7,
    pushedAt: "2026-12-10T00:00:00.000Z",
    githubCreatedAt: "2024-01-01T00:00:00.000Z",
    defaultBranch: "main",
    isArchived: false,
    isFork: false,
    readmePresent: true,
    readmeExcerpt: "Helpful docs",
    fetchedAt: NOW.toISOString(),
    ...overrides,
  });
}

async function createSubmissionFor(
  user: { readonly id: string; readonly login: string },
  repoName = "tool",
  now = NOW,
): Promise<string> {
  const result = await createSubmission(handle.db, {
    userId: user.id,
    repoUrl: `https://github.com/${user.login}/${repoName}`,
    pitch: PITCH,
    projectName: PROJECT_NAME,
    wantedSupport: WANTED_SUPPORT,
    now,
  });
  if (result.kind !== "created") {
    throw new Error(`createSubmission failed: ${result.kind}`);
  }
  return result.submission.id;
}

async function markChecked(id: string, facts = makeFacts()): Promise<void> {
  await claimSubmissionChecks(handle.db, {
    now: NOW,
    staleBefore: new Date(NOW.getTime() - 10 * 60_000),
    limit: 10,
  });
  const evaluation = evaluateSubmissionGates({ facts, nowMs: NOW.getTime() });
  const completed = await completeSubmissionCheck(handle.db, {
    submissionId: id,
    outcome: evaluation.passed ? "checked" : "auto_rejected",
    facts,
    gates: [...evaluation.results],
    rejectReason: evaluation.rejectReason,
    now: NOW,
  });
  if (completed.kind !== "completed") {
    throw new Error(`completeSubmissionCheck skipped: ${completed.kind}`);
  }
}

describe("createSubmission", () => {
  it("normalizes the URL and blocks listed, duplicate pending, invalid and non-owned repos", async () => {
    const user = await createUser(handle, { login: "OctoCat", email: "submitter@example.com" });
    const created = await createSubmission(handle.db, {
      userId: user.id,
      repoUrl: "  https://github.com/OctoCat/Tool/  ",
      pitch: `  ${PITCH}  `,
      projectName: `  ${PROJECT_NAME}  `,
      wantedSupport: `  ${WANTED_SUPPORT}  `,
      now: NOW,
    });
    expect(created.kind).toBe("created");
    if (created.kind !== "created") return;
    expect(created.submission.repoUrl).toBe("https://github.com/octocat/tool");
    expect(created.submission.owner).toBe("octocat");
    expect(created.submission.name).toBe("tool");
    expect(created.submission.pitch).toBe(PITCH);
    expect(created.submission.projectName).toBe(PROJECT_NAME);
    expect(created.submission.wantedSupport).toBe(WANTED_SUPPORT);
    expect(created.submission.submitterDeclaredMaintainer).toBe(false);
    expect(created.submission.submitterIsOwner).toBeNull();
    expect(created.submission.status).toBe("pending");
    expect(created.submission.checkState).toBe("queued");

    // Different case/trailing slash spelling maps to the same pending repo.
    const duplicate = await createSubmission(handle.db, {
      userId: user.id,
      repoUrl: "https://github.com/OCTOCAT/TOOL",
      pitch: PITCH,
      projectName: PROJECT_NAME,
      wantedSupport: WANTED_SUPPORT,
      now: NOW,
    });
    expect(duplicate).toEqual({
      kind: "already_pending",
      existingSubmissionId: created.submission.id,
    });

    const invalid = await createSubmission(handle.db, {
      userId: user.id,
      repoUrl: "https://gitlab.com/octocat/tool",
      pitch: PITCH,
      projectName: PROJECT_NAME,
      wantedSupport: WANTED_SUPPORT,
      now: NOW,
    });
    expect(invalid.kind).toBe("invalid_repo_url");

    const orgOwned = await createSubmission(handle.db, {
      userId: user.id,
      repoUrl: "https://github.com/octocat-labs/tool",
      pitch: PITCH,
      projectName: PROJECT_NAME,
      wantedSupport: WANTED_SUPPORT,
      now: NOW,
    });
    expect(orgOwned).toEqual({ kind: "not_owner", message: "You do not own this repository." });

    const listed = await createRepo(handle, {
      owner: "OctoCat",
      name: "Listed-Repo",
      status: "listed",
      reviewState: "approved",
    });
    const listedResult = await createSubmission(handle.db, {
      userId: user.id,
      repoUrl: "https://github.com/OctoCat/Listed-Repo/",
      pitch: PITCH,
      projectName: PROJECT_NAME,
      wantedSupport: WANTED_SUPPORT,
      now: NOW,
    });
    expect(listedResult).toEqual({ kind: "already_listed", repoId: listed.id });

    const banned = await createUser(handle, { login: "banned-user", bannedAt: NOW });
    expect(
      (
        await createSubmission(handle.db, {
          userId: banned.id,
          repoUrl: "https://github.com/banned-user/other",
          pitch: PITCH,
          projectName: PROJECT_NAME,
          wantedSupport: WANTED_SUPPORT,
          now: NOW,
        })
      ).kind,
    ).toBe("user_banned");
  });

  it("enforces 3 pending per user and 10 per rolling day", async () => {
    const user = await createUser(handle);
    for (let index = 0; index < 3; index += 1) {
      await createSubmissionFor(user, `repo-${index}`);
    }
    const fourth = await createSubmission(handle.db, {
      userId: user.id,
      repoUrl: `https://github.com/${user.login}/repo-4`,
      pitch: PITCH,
      projectName: PROJECT_NAME,
      wantedSupport: WANTED_SUPPORT,
      now: NOW,
    });
    expect(fourth.kind).toBe("limit_reached");
    if (fourth.kind === "limit_reached") {
      expect(fourth.limit).toBe("pending_limit");
      expect(fourth.limits.pendingForUser).toBe(3);
    }

    // Free pending slots by rejecting existing ones, then reach the daily cap.
    await handle.db.update(submissions).set({ status: "rejected" });
    for (let index = 3; index < 10; index += 1) {
      await createSubmissionFor(user, `repo-${index}`);
      await handle.db.update(submissions).set({ status: "rejected" });
    }
    const eleventh = await createSubmission(handle.db, {
      userId: user.id,
      repoUrl: `https://github.com/${user.login}/repo-10`,
      pitch: PITCH,
      projectName: PROJECT_NAME,
      wantedSupport: WANTED_SUPPORT,
      now: new Date(NOW.getTime() + 60_000),
    });
    expect(eleventh.kind).toBe("limit_reached");
    if (eleventh.kind === "limit_reached") {
      expect(eleventh.limit).toBe("daily_limit");
      expect(eleventh.limits.createdLast24h).toBe(10);
    }
  });
});

describe("checks, approve and reject", () => {
  it("requires a checked submission, then approves idempotently with repo, notification and audit", async () => {
    const submitter = await createUser(handle, { email: "submitter@example.com" });
    const reviewer = await createUser(handle, { role: "reviewer" });
    const id = await createSubmissionFor(submitter);

    const early = await approveSubmission(handle.db, {
      submissionId: id,
      actorId: reviewer.id,
      message: DECISION_MESSAGE,
      now: NOW,
    });
    expect(early.kind).toBe("conflict");

    const claims = await claimSubmissionChecks(handle.db, {
      now: NOW,
      staleBefore: new Date(NOW.getTime() - 600_000),
      limit: 10,
    });
    expect(claims).toHaveLength(1);
    expect(claims[0]?.checkState).toBe("checking");
    const facts = makeFacts();
    const evaluation = evaluateSubmissionGates({ facts, nowMs: NOW.getTime() });
    const completed = await completeSubmissionCheck(handle.db, {
      submissionId: id,
      outcome: "checked",
      facts,
      gates: [...evaluation.results],
      rejectReason: null,
      now: NOW,
    });
    expect(completed.kind).toBe("completed");

    await expect(
      approveSubmission(handle.db, {
        submissionId: id,
        actorId: reviewer.id,
        message: "   ",
        now: NOW,
      }),
    ).rejects.toThrow();

    const approved = await approveSubmission(handle.db, {
      submissionId: id,
      actorId: reviewer.id,
      message: `  ${DECISION_MESSAGE}  `,
      now: NOW,
      curatedSummary: "  Curated summary for the repo.  ",
      difficultyHint: "medium",
      difficultyHintIssueCount: 5,
    });
    expect(approved.kind).toBe("approved");
    if (approved.kind !== "approved") return;

    expect(approved.submission.status).toBe("approved");
    expect(approved.submission.curatedSummary).toBe("Curated summary for the repo.");
    expect(approved.submission.decisionMessage).toBe(DECISION_MESSAGE);
    expect(approved.outboxQueued).toBe(true);

    const repoRows = await handle.db.select().from(repos);
    expect(repoRows).toHaveLength(1);
    expect(repoRows[0]).toMatchObject({
      id: approved.repoId,
      status: "listed",
      reviewState: "approved",
      summary: "Curated summary for the repo.",
      githubId: 42424242n,
    });
    expect(repoRows[0]?.discoveryEvidence).toMatchObject({
      submissionId: id,
      manualDifficulty: "medium",
      manualDifficultyIssueCount: 5,
    });

    const outbox = await handle.db.select().from(repoIngestionQueue);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.repoId).toBe(approved.repoId);

    const notifications = await handle.db.select().from(userNotifications);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      userId: submitter.id,
      kind: "admin_message",
      dedupeKey: `submission_decision:${id}:approved`,
      body: DECISION_MESSAGE,
      href: "/my-repo",
    });

    const again = await approveSubmission(handle.db, {
      submissionId: id,
      actorId: reviewer.id,
      message: "Second approval message should not overwrite.",
      now: new Date(NOW.getTime() + 60_000),
    });
    expect(again.kind).toBe("already");
    if (again.kind === "already") {
      expect(again.repoId).toBe(approved.repoId);
      expect(again.submission.decisionMessage).toBe(DECISION_MESSAGE);
    }
    expect(await handle.db.select().from(repoIngestionQueue)).toHaveLength(1);
    expect(await handle.db.select().from(repos)).toHaveLength(1);
    expect(await handle.db.select().from(userNotifications)).toHaveLength(1);

    const audits = await handle.db.select().from(auditLog);
    expect(audits.map((row) => row.action)).toEqual(
      expect.arrayContaining([
        "submission.created",
        "submission.checked",
        "submission.approved",
        "repo.review_approved",
      ]),
    );
  });

  it("rejects with a required message, stores it, and repeats idempotently", async () => {
    const submitter = await createUser(handle, { email: "submitter@example.com" });
    const reviewer = await createUser(handle, { role: "reviewer" });
    const id = await createSubmissionFor(submitter);
    await markChecked(id);

    await expect(
      rejectSubmission(handle.db, {
        submissionId: id,
        actorId: reviewer.id,
        message: "   ",
        now: NOW,
      }),
    ).rejects.toThrow();

    const rejected = await rejectSubmission(handle.db, {
      submissionId: id,
      actorId: reviewer.id,
      message: "Already covered by another listing.",
      now: NOW,
    });
    expect(rejected.kind).toBe("rejected");
    if (rejected.kind !== "rejected") return;
    expect(rejected.submission.status).toBe("rejected");
    expect(rejected.submission.rejectReason).toBe("Already covered by another listing.");
    expect(rejected.submission.decisionMessage).toBe("Already covered by another listing.");

    const notifications = await handle.db.select().from(userNotifications);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      userId: submitter.id,
      kind: "admin_message",
      dedupeKey: `submission_decision:${id}:rejected`,
      body: "Already covered by another listing.",
      href: "/my-repo",
    });

    const again = await rejectSubmission(handle.db, {
      submissionId: id,
      actorId: reviewer.id,
      message: "Second reason should not overwrite.",
      now: new Date(NOW.getTime() + 60_000),
    });
    expect(again.kind).toBe("already");
    const detail = await getSubmissionForReview(handle.db, { submissionId: id });
    expect(detail?.rejectReason).toBe("Already covered by another listing.");
    expect(detail?.decisionMessage).toBe("Already covered by another listing.");

    const approveAfterReject = await approveSubmission(handle.db, {
      submissionId: id,
      actorId: reviewer.id,
      message: DECISION_MESSAGE,
      now: NOW,
    });
    expect(approveAfterReject.kind).toBe("conflict");

    const normalUser = await createUser(handle);
    const otherId = await createSubmissionFor(submitter, "tool-2");
    await markChecked(otherId);
    const forbidden = await rejectSubmission(handle.db, {
      submissionId: otherId,
      actorId: normalUser.id,
      message: "Not allowed.",
      now: NOW,
    });
    expect(forbidden.kind).toBe("actor_forbidden");
  });

  it("records failed checks and refuses approval while queued or failed", async () => {
    const submitter = await createUser(handle);
    const admin = await createUser(handle, { role: "admin" });
    const id = await createSubmissionFor(submitter);
    const queuedApproval = await approveSubmission(handle.db, {
      submissionId: id,
      actorId: admin.id,
      message: DECISION_MESSAGE,
      now: NOW,
    });
    expect(queuedApproval.kind).toBe("conflict");

    await claimSubmissionChecks(handle.db, {
      now: NOW,
      staleBefore: new Date(NOW.getTime() - 600_000),
      limit: 10,
    });
    const failed = await failSubmissionCheck(handle.db, {
      submissionId: id,
      error: "Repository not found",
      now: NOW,
    });
    expect(failed.updated).toBe(true);
    const detail = await getSubmissionForReview(handle.db, { submissionId: id });
    expect(detail?.checkState).toBe("failed");
    expect(detail?.checkError).toBe("Repository not found");

    const failedApproval = await approveSubmission(handle.db, {
      submissionId: id,
      actorId: admin.id,
      message: DECISION_MESSAGE,
      now: NOW,
    });
    expect(failedApproval.kind).toBe("conflict");
  });
});

describe("queue, counts and dashboard reads", () => {
  it("filters queue tabs, counts statuses and pages oldest first", async () => {
    const submitter = await createUser(handle);
    const first = await createSubmissionFor(submitter, "one", new Date("2026-12-17T12:00:00Z"));
    const second = await createSubmissionFor(submitter, "two", new Date("2026-12-18T12:00:00Z"));
    const third = await createSubmissionFor(submitter, "three", new Date("2026-12-19T12:00:00Z"));
    await handle.db
      .update(submissions)
      .set({ status: "rejected" })
      .where(eq(submissions.id, first));
    await handle.db
      .update(submissions)
      .set({ status: "auto_rejected", rejectReason: "Archived" })
      .where(eq(submissions.id, second));

    const pendingPage = await listSubmissionQueue(handle.db, { status: "pending", limit: 1 });
    expect(pendingPage.items.map((item) => item.id)).toEqual([third]);
    expect(pendingPage.nextCursor).toBeNull();

    const rejectedPage = await listSubmissionQueue(handle.db, { status: "rejected" });
    expect(rejectedPage.items.map((item) => item.id)).toEqual([first, second]);

    const approvedPage = await listSubmissionQueue(handle.db, { status: "approved" });
    expect(approvedPage.items).toEqual([]);

    expect(await getSubmissionCounts(handle.db)).toEqual({
      pending: 1,
      approved: 0,
      rejected: 2,
      autoRejected: 1,
      total: 3,
    });

    const mine = await listUserSubmissions(handle.db, { userId: submitter.id, limit: 2 });
    expect(mine.items.map((item) => item.id)).toEqual([third, second]);
    expect(mine.nextCursor).not.toBeNull();
    const next = await listUserSubmissions(handle.db, {
      userId: submitter.id,
      limit: 2,
      cursor: mine.nextCursor ?? undefined,
    });
    expect(next.items.map((item) => item.id)).toEqual([first]);
  });
});

describe("owner status, admin messages and welcome notifications", () => {
  it("returns owner-scoped live status including the curator decision message", async () => {
    const submitter = await createUser(handle);
    const other = await createUser(handle);
    const reviewer = await createUser(handle, { role: "reviewer" });
    const id = await createSubmissionFor(submitter);

    const initial = await getSubmissionStatusForUser(handle.db, {
      submissionId: id,
      userId: submitter.id,
    });
    expect(initial).toMatchObject({
      id,
      projectName: PROJECT_NAME,
      status: "pending",
      checkState: "queued",
      rejectReason: null,
      decisionMessage: null,
    });
    expect(
      await getSubmissionStatusForUser(handle.db, { submissionId: id, userId: other.id }),
    ).toBeNull();

    await markChecked(id);
    const message = "Not a fit for this curated catalog yet.";
    await rejectSubmission(handle.db, {
      submissionId: id,
      actorId: reviewer.id,
      message,
      now: NOW,
    });
    const final = await getSubmissionStatusForUser(handle.db, {
      submissionId: id,
      userId: submitter.id,
    });
    expect(final).toMatchObject({
      id,
      projectName: PROJECT_NAME,
      status: "rejected",
      checkState: "checked",
      rejectReason: message,
      decisionMessage: message,
    });
  });

  it("broadcasts and direct-messages active users with idempotent in-app notifications", async () => {
    const admin = await createUser(handle, { role: "admin", login: "admin-sender" });
    const active = await createUser(handle, { login: "TargetUser" });
    const banned = await createUser(handle, { login: "banned-recipient", bannedAt: NOW });
    const deleted = await createUser(handle, { login: "deleted-recipient", deletedAt: NOW });
    const normal = await createUser(handle);

    const broadcast = await sendAdminMessage(handle.db, {
      actorId: admin.id,
      audience: "all",
      body: "Server maintenance starts at 02:00 UTC.",
      now: NOW,
    });
    expect(broadcast.kind).toBe("sent");
    if (broadcast.kind !== "sent") return;
    expect(broadcast.recipientCount).toBe(3);
    expect(broadcast.message).toMatchObject({
      audience: "all",
      body: "Server maintenance starts at 02:00 UTC.",
      senderLogin: "admin-sender",
      targetLogin: null,
      createdAt: NOW,
    });

    const direct = await sendAdminMessage(handle.db, {
      actorId: admin.id,
      audience: "user",
      targetLogin: "targetuser",
      body: "Thanks for the great issue triage this week.",
      now: new Date(NOW.getTime() + 60_000),
    });
    expect(direct.kind).toBe("sent");
    if (direct.kind !== "sent") return;
    expect(direct.recipientCount).toBe(1);
    expect(direct.message.targetLogin).toBe("TargetUser");

    const rows = await handle.db.select().from(userNotifications);
    expect(rows).toHaveLength(4);
    expect(rows.filter((row) => row.userId === active.id).map((row) => row.kind)).toEqual([
      "admin_message",
      "admin_message",
    ]);
    expect(rows.filter((row) => row.userId === normal.id)).toHaveLength(1);
    expect(rows.filter((row) => row.userId === admin.id)).toHaveLength(1);
    expect(
      rows.find((row) => row.dedupeKey === `admin_message:${broadcast.message.id}:${active.id}`),
    ).toMatchObject({
      kind: "admin_message",
      title: "Message from MUGEN",
      body: "Server maintenance starts at 02:00 UTC.",
      href: null,
      payload: { messageId: broadcast.message.id },
    });
    expect(
      rows.find((row) => row.dedupeKey === `admin_message:${direct.message.id}:${active.id}`)?.body,
    ).toBe("Thanks for the great issue triage this week.");
    expect(rows.some((row) => row.userId === banned.id || row.userId === deleted.id)).toBe(false);

    const missing = await sendAdminMessage(handle.db, {
      actorId: admin.id,
      audience: "user",
      targetLogin: "ghost-member",
      body: "Should not be delivered anywhere.",
      now: NOW,
    });
    expect(missing).toEqual({ kind: "target_not_found", login: "ghost-member" });
    const bannedTarget = await sendAdminMessage(handle.db, {
      actorId: admin.id,
      audience: "user",
      targetLogin: "banned-recipient",
      body: "Should not reach banned members.",
      now: NOW,
    });
    expect(bannedTarget.kind).toBe("target_not_found");
    const deletedTarget = await sendAdminMessage(handle.db, {
      actorId: admin.id,
      audience: "user",
      targetLogin: "deleted-recipient",
      body: "Should not reach deleted members.",
      now: NOW,
    });
    expect(deletedTarget.kind).toBe("target_not_found");

    const forbidden = await sendAdminMessage(handle.db, {
      actorId: normal.id,
      audience: "all",
      body: "Non-admins cannot broadcast.",
      now: NOW,
    });
    expect(forbidden).toEqual({ kind: "actor_forbidden" });

    expect(await handle.db.select().from(adminMessages)).toHaveLength(2);
    const history = await listAdminMessages(handle.db);
    expect(history.map((row) => row.body)).toEqual([
      "Thanks for the great issue triage this week.",
      "Server maintenance starts at 02:00 UTC.",
    ]);
    expect(history[0]).toMatchObject({ audience: "user", targetLogin: "TargetUser" });
    expect(history[1]).toMatchObject({
      audience: "all",
      senderLogin: "admin-sender",
      targetLogin: null,
    });

    const audits = await handle.db.select().from(auditLog);
    expect(audits.filter((row) => row.action === "admin_message.sent")).toHaveLength(2);
  });

  it("creates the welcome notification once per user", async () => {
    const user = await createUser(handle);
    const other = await createUser(handle);

    expect(await ensureWelcomeNotification(handle.db, { userId: user.id, now: NOW })).toBe(true);
    expect(
      await ensureWelcomeNotification(handle.db, {
        userId: user.id,
        now: new Date(NOW.getTime() + 60_000),
      }),
    ).toBe(false);

    const rows = await handle.db.select().from(userNotifications);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: user.id,
      kind: "welcome",
      dedupeKey: `welcome:${user.id}`,
      title: "Welcome to MUGEN",
      href: "/projects",
    });
    expect(rows.some((row) => row.userId === other.id)).toBe(false);
  });
});

describe("admin system helpers", () => {
  it("lists latest/failed job runs and abuse-flagged users", async () => {
    await handle.db.insert(jobRuns).values([
      {
        name: "sync-repo",
        status: "succeeded",
        stats: {},
        startedAt: new Date("2026-12-19T10:00:00Z"),
        finishedAt: new Date("2026-12-19T10:01:00Z"),
      },
      {
        name: "sync-repo",
        status: "succeeded",
        stats: {},
        startedAt: new Date("2026-12-19T11:00:00Z"),
        finishedAt: new Date("2026-12-19T11:01:00Z"),
      },
      {
        name: "revalidate-web",
        status: "failed",
        stats: { errors: [{ message: "boom" }] },
        startedAt: new Date("2026-12-19T09:00:00Z"),
        finishedAt: new Date("2026-12-19T09:00:10Z"),
      },
    ]);
    const latest = await listLatestJobRuns(handle.db);
    expect(latest.map((run) => run.name)).toEqual(["sync-repo", "revalidate-web"]);
    expect(latest[0]?.startedAt.toISOString()).toBe("2026-12-19T11:00:00.000Z");
    const failed = await listFailedJobRuns(handle.db);
    expect(failed.map((run) => run.name)).toEqual(["revalidate-web"]);

    await createUser(handle, {
      login: "flagged",
      abuseFlaggedAt: NOW,
      abuseFlagReason: "burst_farming",
    });
    await createUser(handle, { login: "clean" });
    const flagged = await listAbuseFlaggedUsers(handle.db);
    expect(flagged.map((user) => user.login)).toEqual(["flagged"]);
    expect(flagged[0]?.abuseFlagReason).toBe("burst_farming");
  });

  it("bans/unbans and changes roles only as a stored admin, audited and idempotent", async () => {
    const admin = await createUser(handle, { role: "admin" });
    const reviewer = await createUser(handle, { role: "reviewer" });
    const target = await createUser(handle);

    const forbidden = await banUser(handle.db, {
      actorId: reviewer.id,
      targetUserId: target.id,
      now: NOW,
    });
    expect(forbidden.kind).toBe("actor_forbidden");
    const self = await banUser(handle.db, {
      actorId: admin.id,
      targetUserId: admin.id,
      now: NOW,
    });
    expect(self.kind).toBe("cannot_target_self");

    const banned = await banUser(handle.db, {
      actorId: admin.id,
      targetUserId: target.id,
      reason: "abuse",
      now: NOW,
    });
    expect(banned.kind).toBe("banned");
    const again = await banUser(handle.db, {
      actorId: admin.id,
      targetUserId: target.id,
      now: new Date(NOW.getTime() + 1000),
    });
    expect(again.kind).toBe("already");

    const unbanned = await unbanUser(handle.db, {
      actorId: admin.id,
      targetUserId: target.id,
      now: NOW,
    });
    expect(unbanned.kind).toBe("unbanned");
    const unbanAgain = await unbanUser(handle.db, {
      actorId: admin.id,
      targetUserId: target.id,
      now: NOW,
    });
    expect(unbanAgain.kind).toBe("already");

    const promoted = await setUserRole(handle.db, {
      actorId: admin.id,
      targetUserId: target.id,
      role: "reviewer",
      now: NOW,
    });
    expect(promoted.kind).toBe("updated");
    if (promoted.kind === "updated") expect(promoted.previousRole).toBe("user");
    const promoteAgain = await setUserRole(handle.db, {
      actorId: admin.id,
      targetUserId: target.id,
      role: "reviewer",
      now: NOW,
    });
    expect(promoteAgain.kind).toBe("already");
    const selfRole = await setUserRole(handle.db, {
      actorId: admin.id,
      targetUserId: admin.id,
      role: "user",
      now: NOW,
    });
    expect(selfRole.kind).toBe("cannot_modify_self");
    const reviewerRoleChange = await setUserRole(handle.db, {
      actorId: reviewer.id,
      targetUserId: target.id,
      role: "admin",
      now: NOW,
    });
    expect(reviewerRoleChange.kind).toBe("actor_forbidden");

    await handle.db.update(users).set({ bannedAt: NOW }).where(eq(users.id, admin.id));
    const bannedAdmin = await setUserRole(handle.db, {
      actorId: admin.id,
      targetUserId: target.id,
      role: "user",
      now: NOW,
    });
    expect(bannedAdmin.kind).toBe("actor_forbidden");

    const auditRows = await handle.db.select().from(auditLog);
    expect(auditRows.map((row) => row.action)).toEqual(
      expect.arrayContaining(["user.banned", "user.unbanned", "user.role_changed"]),
    );
  });
});
