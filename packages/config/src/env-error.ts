import type { ZodError } from "zod";

export type EnvRuntime = "web" | "worker";

interface IssueLike {
  readonly path: readonly PropertyKey[];
  readonly code: string;
  readonly input?: unknown;
  readonly message: string;
}

function variableName(issue: IssueLike): string {
  const name = issue.path.map((segment) => String(segment)).join(".");
  return name.length > 0 ? name : "(root)";
}

function describeIssue(issue: IssueLike): string {
  const name = variableName(issue);
  if (issue.code === "invalid_type" && issue.input === undefined) {
    return `${name}: is required`;
  }
  return `${name}: ${issue.message}`;
}

/**
 * Thrown when an environment fails validation. Messages list variable names and
 * reasons only, never the supplied values, so it is safe to log.
 */
export class EnvValidationError extends Error {
  readonly runtime: EnvRuntime;
  readonly variables: readonly string[];

  constructor(runtime: EnvRuntime, error: ZodError) {
    const issues = error.issues as unknown as readonly IssueLike[];
    const variables = [...new Set(issues.map(variableName))];
    const details = issues.map(describeIssue).join("; ");
    super(`Invalid ${runtime} environment: ${details}. See docs/ENV.md.`);
    this.name = "EnvValidationError";
    this.runtime = runtime;
    this.variables = Object.freeze(variables);
  }
}
