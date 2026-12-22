/**
 * Repository detail links. The browsable catalog lives at `/projects`; only
 * individual repository pages keep the `/repos/[owner]/[name]` path.
 */

/** Repo detail path for a full name; falls back to the Projects catalog when malformed. */
export function repoDetailHref(fullName: string): string {
  const parts = fullName.split("/");
  const [first, second] = parts;
  if (
    parts.length !== 2 ||
    first === undefined ||
    second === undefined ||
    first === "" ||
    second === ""
  ) {
    return "/projects";
  }
  return `/repos/${encodeURIComponent(first)}/${encodeURIComponent(second)}`;
}
