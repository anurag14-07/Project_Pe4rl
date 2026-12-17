import { describe, expect, it } from "vitest";
import { classifyDatabaseUrl, DATABASE_URL_CLASS, localResetDecision } from "./database-url.mjs";

describe("classifyDatabaseUrl", () => {
  it("treats localhost as local", () => {
    expect(classifyDatabaseUrl("postgresql://osquest:osquest@localhost:5432/osquest")).toBe(
      DATABASE_URL_CLASS.local,
    );
  });

  it("treats 127.0.0.1 as local", () => {
    expect(classifyDatabaseUrl("postgresql://osquest:osquest@127.0.0.1:5432/osquest")).toBe(
      DATABASE_URL_CLASS.local,
    );
  });

  it("treats the IPv6 loopback as local", () => {
    expect(classifyDatabaseUrl("postgresql://osquest:osquest@[::1]:5432/osquest")).toBe(
      DATABASE_URL_CLASS.local,
    );
  });

  it("is case-insensitive about the host", () => {
    expect(classifyDatabaseUrl("postgresql://osquest:osquest@LOCALHOST:5432/osquest")).toBe(
      DATABASE_URL_CLASS.local,
    );
  });

  it("treats a hosted database as remote", () => {
    const hosted =
      "postgresql://user:pw@ep-example-123456.ap-southeast-1.aws.neon.tech/db?sslmode=require";
    expect(classifyDatabaseUrl(hosted)).toBe(DATABASE_URL_CLASS.remote);
  });

  it("treats a private LAN host as remote", () => {
    expect(classifyDatabaseUrl("postgresql://osquest:osquest@192.168.1.20:5432/osquest")).toBe(
      DATABASE_URL_CLASS.remote,
    );
  });

  it("treats a container hostname as remote", () => {
    expect(classifyDatabaseUrl("postgresql://osquest:osquest@postgres:5432/osquest")).toBe(
      DATABASE_URL_CLASS.remote,
    );
  });

  it("reports a missing value as unknown", () => {
    expect(classifyDatabaseUrl(undefined)).toBe(DATABASE_URL_CLASS.unknown);
    expect(classifyDatabaseUrl(null)).toBe(DATABASE_URL_CLASS.unknown);
    expect(classifyDatabaseUrl("")).toBe(DATABASE_URL_CLASS.unknown);
    expect(classifyDatabaseUrl("   ")).toBe(DATABASE_URL_CLASS.unknown);
  });

  it("reports a malformed value as unknown", () => {
    expect(classifyDatabaseUrl("not-a-url")).toBe(DATABASE_URL_CLASS.unknown);
    expect(classifyDatabaseUrl("osquest:osquest@localhost:5432/osquest")).toBe(
      DATABASE_URL_CLASS.unknown,
    );
  });

  it("reports a non-postgres URL as unknown", () => {
    expect(classifyDatabaseUrl("http://localhost:3000")).toBe(DATABASE_URL_CLASS.unknown);
  });

  it("reports a postgres URL without a host as unknown", () => {
    expect(classifyDatabaseUrl("postgresql:///osquest")).toBe(DATABASE_URL_CLASS.unknown);
  });

  it("never echoes the input", () => {
    const hosted = "postgresql://user:secret@ep-example-123456.aws.neon.tech/db";
    const result = classifyDatabaseUrl(hosted);
    expect(result).toBe(DATABASE_URL_CLASS.remote);
    expect(String(result)).not.toContain("secret");
  });
});

describe("localResetDecision", () => {
  const localDev = "postgresql://osquest:osquest@localhost:5432/osquest_dev";
  const localTest = "postgresql://osquest:osquest@localhost:5432/osquest_test";
  const remote = "postgresql://user:pw@ep-example-123456.aws.neon.tech/db?sslmode=require";

  it("allows loopback dev and test URLs", () => {
    expect(localResetDecision({ databaseUrl: localDev, testDatabaseUrl: localTest })).toEqual({
      allowed: true,
      reason: expect.any(String),
    });
  });

  it("allows an unset test URL", () => {
    expect(localResetDecision({ databaseUrl: localDev }).allowed).toBe(true);
    expect(localResetDecision({ databaseUrl: localDev, testDatabaseUrl: undefined }).allowed).toBe(
      true,
    );
  });

  it("refuses a remote dev URL and names only the variable", () => {
    const decision = localResetDecision({ databaseUrl: remote, testDatabaseUrl: localTest });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("DATABASE_URL");
    expect(decision.reason).not.toContain("neon.tech");
    expect(decision.reason).not.toContain("pw");
  });

  it("refuses a remote test URL even when dev is local", () => {
    const decision = localResetDecision({ databaseUrl: localDev, testDatabaseUrl: remote });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("TEST_DATABASE_URL");
    expect(decision.reason).not.toContain("neon.tech");
  });

  it("refuses a missing or malformed dev URL", () => {
    for (const databaseUrl of [undefined, null, "", "not-a-url"]) {
      const decision = localResetDecision({ databaseUrl, testDatabaseUrl: localTest });
      expect(decision.allowed).toBe(false);
      expect(decision.reason).toContain("DATABASE_URL");
    }
  });

  it("refuses a set-but-malformed test URL", () => {
    const decision = localResetDecision({
      databaseUrl: localDev,
      testDatabaseUrl: "not-a-url",
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("TEST_DATABASE_URL");
  });
});
