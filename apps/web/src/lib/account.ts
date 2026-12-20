/**
 * Shared copy and validation for the owner account data controls
 * (`/settings/account`, `/privacy`, export and deletion).
 */

export const ACCOUNT_DELETE_CONFIRMATION = "DELETE";

export const ACCOUNT_DELETE_BODY_SCHEMA_LIMIT = 512;

/** The destructive API/action requires the literal confirmation word. */
export function parseAccountDeleteConfirmation(value: unknown): boolean {
  return typeof value === "string" && value === ACCOUNT_DELETE_CONFIRMATION;
}

export const ACCOUNT_ACTION_ERRORS = [
  "banned",
  "confirm",
  "invalid_body",
  "rate_limited",
  "not_found",
  "internal_error",
] as const;
export type AccountActionError = (typeof ACCOUNT_ACTION_ERRORS)[number];

const ACCOUNT_ACTION_ERROR_MESSAGES: Readonly<Record<AccountActionError, string>> = {
  banned: "This account cannot change account data.",
  confirm: `Type ${ACCOUNT_DELETE_CONFIRMATION} to confirm account deletion.`,
  invalid_body: "The account request was not valid.",
  rate_limited: "Too many account requests. Please wait and try again.",
  not_found: "We could not find your account. Sign in again to refresh your session.",
  internal_error: "Something went wrong while updating your account. Please try again.",
};

export function accountActionErrorMessage(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (!(ACCOUNT_ACTION_ERRORS as readonly string[]).includes(value)) return null;
  return ACCOUNT_ACTION_ERROR_MESSAGES[value as AccountActionError];
}

export function accountErrorRedirectCode(value: unknown): AccountActionError | null {
  if (typeof value !== "string") return null;
  return (ACCOUNT_ACTION_ERRORS as readonly string[]).includes(value)
    ? (value as AccountActionError)
    : null;
}
