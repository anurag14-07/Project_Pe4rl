import { describe, expect, it } from "vitest";
import {
  assertSafeTestDatabaseUrl,
  isSameDatabase,
  resolveDatabaseUrl,
  resolveTestDatabaseUrl,
  TestDatabaseConfigError,
} from "./index";

const isolated = { rootEnv: {}, localTestEnv: {} } as const;

const CI_DATABASE_URL = "postgresql://osquest:osquest@localhost:5432/osquest";
const CI_TEST_DATABASE_URL = "postgresql://osquest:osquest@localhost:5432/osquest_test";

const DIRECT_NEON =
  "postgresql://user:top-secret@ep-example-123456.ap-southeast-1.aws.neon.tech/neondb?sslmode=require";
const POOLED_NEON =
  "postgresql://user:top-secret@ep-example-123456-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require";

function captureError(fn: () => unknown): TestDatabaseConfigError {
  try {
    fn();
  } catch (error) {
    if (error instanceof TestDatabaseConfigError) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected TestDatabaseConfigError");
}

function expectNoSecrets(message: string): void {
  for (const fragment of ["top-secret", "ep-example-123456", "neon.tech", "user:top-secret"]) {
    expect(message).not.toContain(fragment);
  }
}

describe("resolveTestDatabaseUrl", () => {
  it("reads TEST_DATABASE_URL from the environment first", () => {
    const resolved = resolveTestDatabaseUrl({
      ...isolated,
      env: { TEST_DATABASE_URL: CI_TEST_DATABASE_URL },
      localTestEnv: { TEST_DATABASE_URL: "postgresql://ignored:ignored@localhost:5432/file" },
    });
    expect(resolved).toBe(CI_TEST_DATABASE_URL);
  });

  it("falls back to .env.test.local when the environment has no value", () => {
    const resolved = resolveTestDatabaseUrl({
      ...isolated,
      env: {},
      localTestEnv: { TEST_DATABASE_URL: CI_TEST_DATABASE_URL },
    });
    expect(resolved).toBe(CI_TEST_DATABASE_URL);
  });

  it("refuses to run when TEST_DATABASE_URL is missing", () => {
    const error = captureError(() =>
      resolveTestDatabaseUrl({ ...isolated, env: {}, localTestEnv: {} }),
    );
    expect(error.message).toContain("TEST_DATABASE_URL");
    expect(error.message).toContain(".env.test.local");
  });

  it("never falls back to DATABASE_URL", () => {
    const error = captureError(() =>
      resolveTestDatabaseUrl({
        ...isolated,
        env: { DATABASE_URL: CI_DATABASE_URL },
        rootEnv: { DATABASE_URL: CI_DATABASE_URL },
      }),
    );
    expect(error.message).toContain("TEST_DATABASE_URL");
    expectNoSecrets(error.message);
  });

  it("rejects a malformed TEST_DATABASE_URL without echoing it", () => {
    const error = captureError(() =>
      resolveTestDatabaseUrl({
        ...isolated,
        env: { TEST_DATABASE_URL: "mysql://user:top-secret@ep-example-123456.neon.tech/db" },
      }),
    );
    expect(error.message).toContain("TEST_DATABASE_URL");
    expect(error.message).toContain("postgres://");
    expectNoSecrets(error.message);
  });
});

describe("assertSafeTestDatabaseUrl", () => {
  it("refuses when the test URL equals DATABASE_URL", () => {
    const error = captureError(() =>
      assertSafeTestDatabaseUrl(CI_TEST_DATABASE_URL, {
        ...isolated,
        env: { DATABASE_URL: CI_TEST_DATABASE_URL },
      }),
    );
    expect(error.message).toContain("same database");
    expectNoSecrets(error.message);
  });

  it("refuses pooled and direct endpoints of the same Neon branch", () => {
    const error = captureError(() =>
      assertSafeTestDatabaseUrl(POOLED_NEON, {
        ...isolated,
        env: { DATABASE_URL: DIRECT_NEON },
      }),
    );
    expect(error.message).toContain("same database");
    expectNoSecrets(error.message);
  });

  it("allows a different database on the same pooled/direct pair", () => {
    expect(() =>
      assertSafeTestDatabaseUrl(
        "postgresql://user:top-secret@ep-example-123456-pooler.ap-southeast-1.aws.neon.tech/osquest_test?sslmode=require",
        { ...isolated, env: { DATABASE_URL: DIRECT_NEON } },
      ),
    ).not.toThrow();
  });

  it("treats postgres:// and postgresql://, case and default port as the same database", () => {
    expect(() =>
      assertSafeTestDatabaseUrl("postgres://OSQUEST:other@LOCALHOST:5432/osquest", {
        ...isolated,
        env: { DATABASE_URL: "postgresql://osquest:osquest@localhost/osquest" },
      }),
    ).toThrow(TestDatabaseConfigError);
  });

  it("compares against the root .env when DATABASE_URL is not in the environment", () => {
    expect(() =>
      assertSafeTestDatabaseUrl(CI_TEST_DATABASE_URL, {
        env: {},
        localTestEnv: {},
        rootEnv: { DATABASE_URL: CI_TEST_DATABASE_URL },
      }),
    ).toThrow(TestDatabaseConfigError);
  });

  it("passes in the simulated CI environment (different database names, same server)", () => {
    const resolved = resolveTestDatabaseUrl({
      ...isolated,
      env: {
        DATABASE_URL: CI_DATABASE_URL,
        TEST_DATABASE_URL: CI_TEST_DATABASE_URL,
      },
    });
    expect(resolved).toBe(CI_TEST_DATABASE_URL);
  });
});

describe("isSameDatabase", () => {
  it("strips only the -pooler suffix from the first host label", () => {
    expect(isSameDatabase(DIRECT_NEON, POOLED_NEON)).toBe(true);
    expect(
      isSameDatabase(
        "postgresql://u:p@a-pooler.example.com/db",
        "postgresql://u:p@a.example.com/db",
      ),
    ).toBe(true);
    expect(
      isSameDatabase(
        "postgresql://u:p@db.example.com/db",
        "postgresql://u:p@db-pooler.example.com/db",
      ),
    ).toBe(true);
    expect(
      isSameDatabase(
        "postgresql://u:p@a-pooler.example.com/db",
        "postgresql://u:p@a.example.com/other",
      ),
    ).toBe(false);
  });

  it("returns false for unparseable input", () => {
    expect(isSameDatabase("not-a-url", DIRECT_NEON)).toBe(false);
  });
});

describe("resolveDatabaseUrl", () => {
  it("reads DATABASE_URL from the environment or root .env and validates it", () => {
    expect(
      resolveDatabaseUrl({
        env: { DATABASE_URL: CI_DATABASE_URL },
        rootEnv: {},
        localTestEnv: {},
      }),
    ).toBe(CI_DATABASE_URL);
    expect(
      resolveDatabaseUrl({
        env: {},
        rootEnv: { DATABASE_URL: CI_DATABASE_URL },
        localTestEnv: {},
      }),
    ).toBe(CI_DATABASE_URL);
  });

  it("reports a missing or malformed value by variable name only", () => {
    const missing = captureError(() =>
      resolveDatabaseUrl({ env: {}, rootEnv: {}, localTestEnv: {} }),
    );
    expect(missing.message).toContain("DATABASE_URL");
    const malformed = captureError(() =>
      resolveDatabaseUrl({
        env: { DATABASE_URL: "mysql://user:top-secret@localhost/db" },
        rootEnv: {},
        localTestEnv: {},
      }),
    );
    expect(malformed.message).toContain("DATABASE_URL");
    expectNoSecrets(malformed.message);
  });
});
