import { describe, expect, it } from "vitest";
import {
  ACCOUNT_DELETE_CONFIRMATION,
  accountActionErrorMessage,
  accountErrorRedirectCode,
  parseAccountDeleteConfirmation,
} from "./account";

describe("account helpers", () => {
  it("requires the exact DELETE confirmation", () => {
    expect(ACCOUNT_DELETE_CONFIRMATION).toBe("DELETE");
    expect(parseAccountDeleteConfirmation("DELETE")).toBe(true);
    expect(parseAccountDeleteConfirmation("delete")).toBe(false);
    expect(parseAccountDeleteConfirmation(" DELETE")).toBe(false);
    expect(parseAccountDeleteConfirmation(undefined)).toBe(false);
    expect(parseAccountDeleteConfirmation(42)).toBe(false);
  });

  it("maps known error codes to stable copy", () => {
    expect(accountActionErrorMessage("confirm")).toBe("Type DELETE to confirm account deletion.");
    expect(accountActionErrorMessage("rate_limited")).toContain("Too many account requests");
    expect(accountActionErrorMessage("<script>")).toBeNull();
    expect(accountActionErrorMessage(undefined)).toBeNull();
    expect(accountErrorRedirectCode("not_found")).toBe("not_found");
    expect(accountErrorRedirectCode("unknown")).toBeNull();
  });
});
