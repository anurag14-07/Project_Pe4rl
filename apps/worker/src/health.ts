import { createServer, type Server } from "node:http";
import type { Pool } from "pg";
import type { JobName } from "./payloads";
import { lastSuccessfulRuns } from "./store";

export interface HealthInfo {
  readonly ok: boolean;
  readonly db: "ok" | "error";
  readonly queues: Readonly<Record<string, { depth: number | null; lastSuccessAt: string | null }>>;
}

export async function collectHealth(pool: Pool, jobNames: readonly JobName[]): Promise<HealthInfo> {
  let dbOk = false;
  const queues: Record<string, { depth: number | null; lastSuccessAt: string | null }> = {};
  for (const name of jobNames) {
    queues[name] = { depth: null, lastSuccessAt: null };
  }
  try {
    await pool.query("SELECT 1");
    dbOk = true;
  } catch {
    return { ok: false, db: "error", queues };
  }
  try {
    const runs = await lastSuccessfulRuns(pool);
    for (const run of runs) {
      const entry = queues[run.name];
      if (entry !== undefined) {
        queues[run.name] = {
          depth: entry.depth,
          lastSuccessAt: run.finishedAt?.toISOString() ?? null,
        };
      }
    }
  } catch {
    // job_runs unreadable: depth/lastSuccess stay null rather than leaking errors.
  }
  try {
    const depth = await pool.query(
      `SELECT name, COUNT(*)::int AS n FROM pgboss.job
       WHERE state IN ('created', 'retry', 'active') GROUP BY name`,
    );
    for (const row of depth.rows as Array<{ name: string; n: number }>) {
      const entry = queues[row.name];
      if (entry !== undefined) {
        queues[row.name] = { depth: row.n, lastSuccessAt: entry.lastSuccessAt };
      }
    }
  } catch {
    // pg-boss schema may not exist yet on a fresh database.
  }
  return { ok: dbOk, db: "ok", queues };
}

export function startHealthServer(pool: Pool, jobNames: readonly JobName[], port: number): Server {
  const server = createServer((request, response) => {
    void (async () => {
      if (request.url !== "/healthz" || request.method !== "GET") {
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: false }));
        return;
      }
      const info = await collectHealth(pool, jobNames);
      response.writeHead(info.ok ? 200 : 503, { "content-type": "application/json" });
      response.end(JSON.stringify(info));
    })();
  });
  server.listen(port);
  return server;
}
