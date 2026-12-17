/**
 * Conditional-request validators only. Bodies are deliberately not stored here:
 * the worker's http_cache table has no body column, and a 304 carries no body.
 * Only send If-None-Match when the caller still holds the corresponding row.
 */
export interface ETagValidator {
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly bodyHash: string | null;
  readonly fetchedAt: Date;
}

export interface ETagStore {
  get(key: string): Promise<ETagValidator | undefined>;
  set(key: string, validator: ETagValidator): Promise<void>;
  delete?(key: string): Promise<void>;
}

/** Cache key for a conditional request. Never contains credentials or headers. */
export function conditionalRequestKey(method: string, url: string): string {
  return `${method.toUpperCase()} ${url}`;
}

/** Default in-memory store for tests and single-process use. */
export class InMemoryETagStore implements ETagStore {
  readonly #entries = new Map<string, ETagValidator>();

  async get(key: string): Promise<ETagValidator | undefined> {
    return this.#entries.get(key);
  }

  async set(key: string, validator: ETagValidator): Promise<void> {
    this.#entries.set(key, Object.freeze({ ...validator }));
  }

  async delete(key: string): Promise<void> {
    this.#entries.delete(key);
  }

  clear(): void {
    this.#entries.clear();
  }
}
