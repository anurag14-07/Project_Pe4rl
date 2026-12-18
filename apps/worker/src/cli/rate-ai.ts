import type { RateAiPreview } from "../jobs/rate-ai";
import { parseRateAiArgs } from "./rate-ai-args";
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
  }
  console.log(
    `rate-ai: scanned=${Number(stats.itemsProcessed)} rated=${Number(stats.rated)} updated=${Number(stats.updated)} fallbacks=${Number(stats.fallbacks)} skipped=${Number(stats.skippedCurrent)} affectedRepos=${Number(stats.affectedRepos)} budgetExhausted=${String(stats.budgetExhausted === true)} errors=${stats.errors.length}`,
  );
  if (stats.errors.length > 0) {
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`rate-ai: failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await runtime.close();
}
