import type { ETagStore, ETagValidator } from "@osquest/github";
import type { Pool } from "pg";

/**
 * DB-backed ETagStore over http_cache (validators only, no bodies).
 * Callers must only use it when the corresponding repo row exists:
 * a 304 returns no body (see docs/GITHUB_API_NOTES.md).
 */
export class DbETagStore implements ETagStore {
  readonly #pool: Pool;
  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async get(key: string): Promise<ETagValidator | undefined> {
    const result = await this.#pool.query(
      "SELECT etag, last_modified, body_hash, fetched_at FROM http_cache WHERE cache_key = $1",
      [key],
    );
    const row = result.rows[0] as
      | {
          etag: string | null;
          last_modified: string | null;
          body_hash: string | null;
          fetched_at: Date;
        }
      | undefined;
    if (row === undefined) {
      return undefined;
    }
    return {
      etag: row.etag,
      lastModified: row.last_modified,
      bodyHash: row.body_hash,
      fetchedAt: row.fetched_at instanceof Date ? row.fetched_at : new Date(row.fetched_at),
    };
  }

  async set(key: string, validator: ETagValidator): Promise<void> {
    await this.#pool.query(
      `INSERT INTO http_cache (cache_key, etag, last_modified, body_hash, fetched_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (cache_key) DO UPDATE SET
         etag = EXCLUDED.etag, last_modified = EXCLUDED.last_modified,
         body_hash = EXCLUDED.body_hash, fetched_at = EXCLUDED.fetched_at`,
      [key, validator.etag, validator.lastModified, validator.bodyHash, validator.fetchedAt],
    );
  }

  async delete(key: string): Promise<void> {
    await this.#pool.query("DELETE FROM http_cache WHERE cache_key = $1", [key]);
  }
}
