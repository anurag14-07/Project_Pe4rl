import type { z } from "zod";

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class QueryInputError extends Error {
  override readonly name: string = "QueryInputError";
}

export class InvalidCursorError extends QueryInputError {
  override readonly name: string = "InvalidCursorError";
}

export function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const paths = [
      ...new Set(result.error.issues.map((issue) => issue.path.join(".") || "(root)")),
    ];
    throw new QueryInputError(`Invalid query input: ${paths.join(", ")}`);
  }
  return result.data;
}

export function encodeCursor(payload: Record<string, string>): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

/** Decodes an opaque keyset cursor. Error messages never include the raw value. */
export function decodeCursor<T>(cursor: string, schema: z.ZodType<T>): T {
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw new InvalidCursorError("Invalid pagination cursor");
  }
  const result = schema.safeParse(decoded);
  if (!result.success) {
    throw new InvalidCursorError("Invalid pagination cursor");
  }
  return result.data;
}
