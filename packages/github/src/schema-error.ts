import type { z } from "zod";
import type { SchemaMismatchError } from "./errors";

function pathToString(path: readonly PropertyKey[]): string {
  const joined = path.map((segment) => String(segment)).join(".");
  return joined.length > 0 ? joined : "(root)";
}

export function formatZodIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${pathToString(issue.path)}: ${issue.message}`);
}

export interface SchemaErrorContext {
  readonly method: string;
  readonly url: string;
  readonly status: number | null;
  readonly requestId: string | null;
}

export function buildSchemaMismatchError(
  context: SchemaErrorContext,
  error: z.ZodError,
): SchemaMismatchError {
  const issues = formatZodIssues(error);
  return {
    kind: "schema_mismatch",
    retryable: false,
    status: context.status,
    method: context.method,
    url: context.url,
    requestId: context.requestId,
    message: "GitHub response did not match the expected schema",
    issues,
  };
}
