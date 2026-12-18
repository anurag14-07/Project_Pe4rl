import { createCliRuntime } from "./runtime";

const runtime = createCliRuntime();
try {
  const stats = await runtime.runner.run("rerate-issues", {}, "cli-rerate-issues");
  console.log(
    `rerate-issues: scanned=${Number(stats.itemsProcessed)} updated=${Number(stats.updated)} affectedRepos=${Number(stats.affectedRepos)} errors=${stats.errors.length}`,
  );
  if (stats.errors.length > 0) {
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`rerate-issues: failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await runtime.close();
}
