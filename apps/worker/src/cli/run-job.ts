import { isJobName } from "../payloads";
import { createCliRuntime } from "./runtime";

const [name, payloadJson] = process.argv.slice(2);

if (name === undefined || !isJobName(name)) {
  console.error("Usage: pnpm worker:run-job <job-name> [payloadJson]");
  process.exit(2);
}

let payload: unknown = {};
if (payloadJson !== undefined && payloadJson.length > 0) {
  try {
    payload = JSON.parse(payloadJson) as unknown;
  } catch {
    console.error("Payload must be valid JSON");
    process.exit(2);
  }
}

const runtime = createCliRuntime();
try {
  const stats = await runtime.runner.run(name, payload, `cli-${name}`);
  console.log(
    `run-job ${name}: ok items=${stats.itemsProcessed} apiCalls=${stats.apiCalls} notModified=${stats.notModifiedHits} errors=${stats.errors.length}`,
  );
} catch (error) {
  console.error(
    `run-job ${name}: failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
} finally {
  await runtime.close();
}
