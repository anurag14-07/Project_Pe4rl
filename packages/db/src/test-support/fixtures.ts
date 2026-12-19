import type { DatabaseHandle } from "../client";
import { issues, repos, users } from "../schema";

export async function createUser(
  handle: DatabaseHandle,
  overrides: Partial<typeof users.$inferInsert> = {},
): Promise<typeof users.$inferSelect> {
  const suffix = crypto.randomUUID().slice(0, 8);
  const [row] = await handle.db
    .insert(users)
    .values({
      githubId: BigInt(`9${Math.floor(Math.random() * 1e12)}`),
      login: `user-${suffix}`,
      ...overrides,
    })
    .returning();
  if (row === undefined) {
    throw new Error("createUser insert returned no row");
  }
  return row;
}

export async function createRepo(
  handle: DatabaseHandle,
  overrides: Partial<typeof repos.$inferInsert> = {},
): Promise<typeof repos.$inferSelect> {
  const suffix = crypto.randomUUID().slice(0, 8);
  const owner = overrides.owner ?? `org-${suffix}`;
  const name = overrides.name ?? `repo-${suffix}`;
  const [row] = await handle.db
    .insert(repos)
    .values({
      githubId: BigInt(`8${Math.floor(Math.random() * 1e12)}`),
      nodeId: `R_${suffix}`,
      owner,
      name,
      fullName: `${owner}/${name}`,
      status: "listed",
      reviewState: "approved",
      approvedAt: new Date(),
      listedAt: new Date(),
      ...overrides,
    })
    .returning();
  if (row === undefined) {
    throw new Error("createRepo insert returned no row");
  }
  return row;
}

export async function createIssue(
  handle: DatabaseHandle,
  repoId: string,
  overrides: Partial<typeof issues.$inferInsert> = {},
): Promise<typeof issues.$inferSelect> {
  const suffix = crypto.randomUUID().slice(0, 8);
  const now = new Date();
  const [row] = await handle.db
    .insert(issues)
    .values({
      githubId: BigInt(`7${Math.floor(Math.random() * 1e12)}`),
      nodeId: `I_${suffix}`,
      repoId,
      number: Math.floor(Math.random() * 1_000_000) + 1,
      title: `Issue ${suffix}`,
      state: "open",
      githubCreatedAt: now,
      githubUpdatedAt: now,
      rating: 1200,
      ratingSource: "heuristic",
      ratingState: "rated",
      ratingReasons: ["Fixture heuristic rating."],
      points: 120,
      ...overrides,
    })
    .returning();
  if (row === undefined) {
    throw new Error("createIssue insert returned no row");
  }
  return row;
}
