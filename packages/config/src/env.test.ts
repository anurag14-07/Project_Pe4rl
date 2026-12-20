import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  EnvValidationError,
  findWorkspaceRoot,
  loadTestEnv,
  parseEnvFile,
  parseWebEnv,
  parseWorkerEnv,
  type WebEnv,
  type WorkerEnv,
} from "./index";

function requireRoot(): string {
  const root = findWorkspaceRoot();
  if (root === undefined) {
    throw new Error("Could not locate the workspace root");
  }
  return root;
}

const root = requireRoot();
const exampleEnv = parseEnvFile(path.join(root, ".env.example"));
const testEnv = parseEnvFile(path.join(root, ".env.test"));

function without(source: Record<string, string>, key: string): Record<string, string> {
  const copy: Record<string, string> = { ...source };
  delete copy[key];
  return copy;
}

function captureEnvError(parse: () => unknown): EnvValidationError {
  try {
    parse();
  } catch (error) {
    if (error instanceof EnvValidationError) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected EnvValidationError to be thrown");
}

describe("webEnvSchema", () => {
  it("parses .env.example into a frozen web config without exposing GitHub tokens", () => {
    const web: WebEnv = parseWebEnv(exampleEnv);

    expect(web.SITE_URL).toBe("http://localhost:3000");
    expect(web.LOG_LEVEL).toBe("info");
    expect(web.ADMIN_GITHUB_IDS).toEqual(["1000000000000000001", "1000000000000000002"]);
    expect(Object.isFrozen(web)).toBe(true);
    expect(Object.isFrozen(web.ADMIN_GITHUB_IDS)).toBe(true);
    expect("GITHUB_TOKENS" in web).toBe(false);
  });

  it("does not require worker-only variables", () => {
    const web = parseWebEnv(without(exampleEnv, "GITHUB_TOKENS"));
    expect(web.DATABASE_URL).toBe(exampleEnv.DATABASE_URL);
  });

  it("fails with the missing variable name and never echoes values", () => {
    const error = captureEnvError(() => parseWebEnv(without(exampleEnv, "AUTH_SECRET")));

    expect(error.runtime).toBe("web");
    expect(error.variables).toEqual(["AUTH_SECRET"]);
    expect(error.message).toContain("AUTH_SECRET");
    expect(error.message).toContain("is required");
    expect(error.message).not.toContain(exampleEnv.AUTH_GITHUB_SECRET ?? "");
    expect(error.message).not.toContain(exampleEnv.DATABASE_URL ?? "");
  });

  it("names malformed variables", () => {
    const badSiteUrl = captureEnvError(() =>
      parseWebEnv({ ...exampleEnv, SITE_URL: "ftp://osquest.example" }),
    );
    expect(badSiteUrl.variables).toEqual(["SITE_URL"]);
    expect(badSiteUrl.message).toContain("SITE_URL");

    const badAdmins = captureEnvError(() =>
      parseWebEnv({ ...exampleEnv, ADMIN_GITHUB_IDS: "123,not-a-number" }),
    );
    expect(badAdmins.variables).toEqual(["ADMIN_GITHUB_IDS"]);
    expect(badAdmins.message).toContain("ADMIN_GITHUB_IDS");

    const shortSecret = captureEnvError(() =>
      parseWebEnv({ ...exampleEnv, AUTH_SECRET: "too-short" }),
    );
    expect(shortSecret.variables).toEqual(["AUTH_SECRET"]);
    expect(shortSecret.message).not.toContain("too-short");
  });

  it("normalizes the site URL and defaults LOG_LEVEL and AI_RATING_ENABLED", () => {
    const web = parseWebEnv({
      ...without(exampleEnv, "LOG_LEVEL"),
      SITE_URL: "https://osquest.example///",
    });

    expect(web.SITE_URL).toBe("https://osquest.example");
    expect(web.LOG_LEVEL).toBe("info");
    expect(web.AI_RATING_ENABLED).toBe(false);

    const enabled = parseWebEnv({ ...exampleEnv, AI_RATING_ENABLED: "true" });
    expect(enabled.AI_RATING_ENABLED).toBe(true);
  });

  it("rejects a malformed AI_RATING_ENABLED, naming the variable only", () => {
    const error = captureEnvError(() =>
      parseWebEnv({ ...exampleEnv, AI_RATING_ENABLED: "yes-please" }),
    );
    expect(error.variables).toEqual(["AI_RATING_ENABLED"]);
    expect(error.message).toContain("AI_RATING_ENABLED");
    expect(error.message).not.toContain("yes-please");
  });

  it("accepts an optional Sentry DSN and rejects malformed values without echoing them", () => {
    expect(parseWebEnv(exampleEnv).SENTRY_DSN).toBeUndefined();

    const valid = parseWebEnv({
      ...exampleEnv,
      SENTRY_DSN: "https://publickey@o12345.ingest.sentry.io/67890",
    });
    expect(valid.SENTRY_DSN).toBe("https://publickey@o12345.ingest.sentry.io/67890");

    const error = captureEnvError(() =>
      parseWebEnv({ ...exampleEnv, SENTRY_DSN: "not-a-dsn secret-value" }),
    );
    expect(error.variables).toEqual(["SENTRY_DSN"]);
    expect(error.message).toContain("SENTRY_DSN");
    expect(error.message).not.toContain("secret-value");
  });
});

describe("workerEnvSchema", () => {
  it("parses .env.example into a frozen worker config with a token pool", () => {
    const worker: WorkerEnv = parseWorkerEnv(exampleEnv);

    expect(worker.GITHUB_TOKENS).toEqual([
      "ghp_local_dev_placeholder_token_1",
      "ghp_local_dev_placeholder_token_2",
    ]);
    expect(worker.LOG_LEVEL).toBe("info");
    expect(Object.isFrozen(worker)).toBe(true);
    expect(Object.isFrozen(worker.GITHUB_TOKENS)).toBe(true);
    expect("AUTH_SECRET" in worker).toBe(false);
    expect("ADMIN_GITHUB_IDS" in worker).toBe(false);
    expect(worker.RESEND_API_KEY).toBe("re_local_dev_placeholder_key");
    expect(worker.EMAIL_FROM).toBe("OSQuest <onboarding@resend.dev>");
    expect(worker.CURATOR_EMAIL).toBe("curator@example.com");
  });

  it("allows email delivery settings to be omitted for a local worker", () => {
    const worker = parseWorkerEnv(
      without(without(without(exampleEnv, "RESEND_API_KEY"), "CURATOR_EMAIL"), "EMAIL_FROM"),
    );
    expect(worker.RESEND_API_KEY).toBeUndefined();
    expect(worker.CURATOR_EMAIL).toBeUndefined();
    expect(worker.EMAIL_FROM).toBe("OSQuest <onboarding@resend.dev>");
  });

  it("rejects a malformed CURATOR_EMAIL naming the variable only", () => {
    const error = captureEnvError(() =>
      parseWorkerEnv({ ...exampleEnv, CURATOR_EMAIL: "not-an-email" }),
    );
    expect(error.variables).toEqual(["CURATOR_EMAIL"]);
    expect(error.message).not.toContain("not-an-email");
  });

  it("does not require web-only variables", () => {
    const worker = parseWorkerEnv(without(exampleEnv, "AUTH_SECRET"));
    expect(worker.SITE_URL).toBe("http://localhost:3000");
  });

  it("reports every missing required variable", () => {
    const error = captureEnvError(() => parseWorkerEnv({ SITE_URL: "http://localhost:3000" }));

    expect(error.runtime).toBe("worker");
    expect(error.variables).toEqual(
      expect.arrayContaining(["DATABASE_URL", "GITHUB_TOKENS", "REVALIDATE_SECRET"]),
    );
    expect(error.message).not.toContain("http://localhost:3000");
  });

  it("rejects an empty pool or tokens containing whitespace", () => {
    const empty = captureEnvError(() => parseWorkerEnv({ ...exampleEnv, GITHUB_TOKENS: " , , " }));
    expect(empty.variables).toEqual(["GITHUB_TOKENS"]);

    const spaced = captureEnvError(() =>
      parseWorkerEnv({ ...exampleEnv, GITHUB_TOKENS: "token one,token-two" }),
    );
    expect(spaced.variables).toEqual(["GITHUB_TOKENS"]);
  });

  it("trims and deduplicates comma-separated values", () => {
    const worker = parseWorkerEnv({
      ...exampleEnv,
      GITHUB_TOKENS: " token-a , token-b , token-a ",
    });
    expect(worker.GITHUB_TOKENS).toEqual(["token-a", "token-b"]);
  });

  it("accepts an optional Sentry DSN for worker error events", () => {
    expect(parseWorkerEnv(exampleEnv).SENTRY_DSN).toBeUndefined();
    const worker = parseWorkerEnv({
      ...exampleEnv,
      SENTRY_DSN: "https://publickey@o12345.ingest.sentry.io/67890",
    });
    expect(worker.SENTRY_DSN).toBe("https://publickey@o12345.ingest.sentry.io/67890");
    const error = captureEnvError(() =>
      parseWorkerEnv({ ...exampleEnv, SENTRY_DSN: "javascript:alert(1)" }),
    );
    expect(error.variables).toEqual(["SENTRY_DSN"]);
    expect(error.message).not.toContain("alert(1)");
  });
});

describe("loadTestEnv", () => {
  it("loads .env.test into process.env and overrides ambient values", () => {
    const previousSiteUrl = process.env.SITE_URL;
    const previousLogLevel = process.env.LOG_LEVEL;
    try {
      process.env.SITE_URL = "http://ambient.example";
      process.env.LOG_LEVEL = "debug";

      const loadedPath = loadTestEnv();

      expect(loadedPath).toBe(path.join(root, ".env.test"));
      expect(process.env.SITE_URL).toBe(testEnv.SITE_URL);
      expect(process.env.LOG_LEVEL).toBe("silent");
      expect(parseWebEnv(process.env).ADMIN_GITHUB_IDS).toEqual([
        "900000000000000001",
        "900000000000000002",
      ]);
      expect(parseWorkerEnv(process.env).GITHUB_TOKENS).toEqual([
        "test_github_token_one",
        "test_github_token_two",
      ]);
    } finally {
      if (previousSiteUrl === undefined) {
        delete process.env.SITE_URL;
      } else {
        process.env.SITE_URL = previousSiteUrl;
      }
      if (previousLogLevel === undefined) {
        delete process.env.LOG_LEVEL;
      } else {
        process.env.LOG_LEVEL = previousLogLevel;
      }
    }
  });

  it("can keep ambient values when override is false", () => {
    const previousSiteUrl = process.env.SITE_URL;
    try {
      process.env.SITE_URL = "http://ambient.example";
      loadTestEnv({ override: false });
      expect(process.env.SITE_URL).toBe("http://ambient.example");
    } finally {
      if (previousSiteUrl === undefined) {
        delete process.env.SITE_URL;
      } else {
        process.env.SITE_URL = previousSiteUrl;
      }
    }
  });

  it("exports frozen runtime config objects once the test env is loaded", async () => {
    loadTestEnv();
    const { webEnv } = await import("./web-env");
    const { workerEnv } = await import("./worker-env");

    expect(webEnv.SITE_URL).toBe("http://localhost:3000");
    expect(webEnv.LOG_LEVEL).toBe("silent");
    expect(workerEnv.GITHUB_TOKENS).toEqual(["test_github_token_one", "test_github_token_two"]);
    expect(Object.isFrozen(webEnv)).toBe(true);
    expect(Object.isFrozen(workerEnv)).toBe(true);
  });
});
