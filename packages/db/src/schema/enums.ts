import { pgEnum } from "drizzle-orm/pg-core";

export const userRoleEnum = pgEnum("user_role", ["user", "reviewer", "admin"]);
export const maintainerSourceEnum = pgEnum("maintainer_source", [
  "contributor",
  "codeowners",
  "submitter",
]);
export const repoStatusEnum = pgEnum("repo_status", ["listed", "hidden", "removed"]);
export const repoReviewStateEnum = pgEnum("repo_review_state", [
  "pending",
  "approved",
  "dismissed",
]);
export const qualityGateStatusEnum = pgEnum("quality_gate_status", ["pass", "fail", "unknown"]);
export const discoveryRequestStatusEnum = pgEnum("discovery_request_status", [
  "queued",
  "running",
  "completed",
  "failed",
]);
export const issueRatingStateEnum = pgEnum("issue_rating_state", [
  "pending",
  "rated",
  "rating_failed",
  "manual_review",
]);
export const issueStateEnum = pgEnum("issue_state", ["open", "closed"]);
export const difficultyEnum = pgEnum("issue_difficulty", ["easy", "medium", "hard"]);
export const ratingSourceEnum = pgEnum("issue_rating_source", [
  "heuristic",
  "label",
  "manual",
  "ai",
  "calibrated",
]);
export const claimStatusEnum = pgEnum("claim_status", [
  "active",
  "merged",
  "abandoned",
  "expired",
  "rejected",
]);
export const pointReasonEnum = pgEnum("point_reason", [
  "merged_pr",
  "revert",
  "bonus",
  "adjustment",
]);
export const submissionStatusEnum = pgEnum("submission_status", [
  "pending",
  "approved",
  "rejected",
  "auto_rejected",
]);
export const submissionCheckStateEnum = pgEnum("submission_check_state", [
  "queued",
  "checking",
  "checked",
  "failed",
]);
export const decorationRarityEnum = pgEnum("decoration_rarity", [
  "common",
  "rare",
  "epic",
  "legendary",
]);
export const decorationKindEnum = pgEnum("decoration_kind", ["frame", "badge", "name_effect"]);
export const notificationKindEnum = pgEnum("notification_kind", [
  "points_awarded",
  "decoration_unlocked",
  "welcome",
  "admin_message",
]);
export const adminMessageAudienceEnum = pgEnum("admin_message_audience", ["all", "user"]);
export const jobStatusEnum = pgEnum("job_status", ["running", "succeeded", "failed"]);
