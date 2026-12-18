export interface RateAiCliArgs {
  readonly dryRun: boolean;
  readonly limit?: number;
}

function parseLimit(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error("--limit must be a positive whole number");
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isInteger(value) || value < 1 || value > 10000) {
    throw new Error("--limit must be between 1 and 10000");
  }
  return value;
}

/** Parses `--dry-run`, `--limit N` and `--limit=N` for the rate-ai CLI. */
export function parseRateAiArgs(argv: readonly string[]): RateAiCliArgs {
  let dryRun = false;
  let limit: number | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--limit") {
      const next = argv[index + 1];
      if (next === undefined) {
        throw new Error("--limit requires a value");
      }
      limit = parseLimit(next);
      index += 1;
      continue;
    }
    if (arg.startsWith("--limit=")) {
      limit = parseLimit(arg.slice("--limit=".length));
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  return limit === undefined ? { dryRun } : { dryRun, limit };
}
