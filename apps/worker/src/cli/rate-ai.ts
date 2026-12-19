import type { RateAiPreview } from "../jobs/rate-ai";
import { parseRateAiArgs } from "./rate-ai-args";
import {
  formatRateAiDryRunFailure,
  formatRateAiSummary,
  type RateAiDryRunFailure,
} from "./rate-ai-summary";
import { createCliRuntime } from "./runtime";

let args: ReturnType<typeof parseRateAiArgs>;
try {
  args = parseRateAiArgs(process.argv.slice(2));
} catch (error) {
  console.error(`rate-ai: ${error instanceof Error ? error.message : String(error)}`);
  console.error("Usage: pnpm worker:rate-ai [--dry-run] [--limit N]");
  process.exit(2);
}

const runtime = createCliRuntime();
try {
  const payload = {
    ...(args.dryRun ? { dryRun: true } : {}),
    ...(args.limit !== undefined ? { limit: args.limit } : {}),
  };
  const stats = await runtime.runner.run("rate-ai", payload, "cli-rate-ai");
  const previews = Array.isArray(stats.previews) ? (stats.previews as RateAiPreview[]) : [];
  if (args.dryRun) {
    for (const preview of previews) {
      console.log(`${preview.rating}\t${preview.title}\t${preview.reason}`);
    }
    const failures = Array.isArray(stats.dryRunFailures)
      ? (stats.dryRunFailures as RateAiDryRunFailure[])
      : [];
    for (const failure of failures) {
      const line = formatRateAiDryRunFailure(failure);
      if (line !== null) {
        console.log(line);
      }
    }
  }
  console.log(formatRateAiSummary(stats));
  if (stats.errors.length > 0) {
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`rate-ai: failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await runtime.close();
}
