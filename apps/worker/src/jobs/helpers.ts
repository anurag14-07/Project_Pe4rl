/** CODEOWNERS/MAINTAINERS: one `pattern @owner ...` per line; keep individual logins. */
export function parseMaintainerLogins(content: string): string[] {
  const logins: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#") || line.startsWith("!")) {
      continue;
    }
    const tokens = line.split(/\s+/);
    for (const token of tokens.slice(1)) {
      if (!token.startsWith("@")) {
        continue;
      }
      const rest = token.slice(1);
      if (rest.includes("/")) {
        continue; // org/team: cannot expand to members without another API call
      }
      if (/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(rest) && !seen.has(rest.toLowerCase())) {
        seen.add(rest.toLowerCase());
        logins.push(rest);
      }
    }
  }
  return logins;
}

/** First meaningful README paragraph, markdown-lite stripped, capped for repos.summary. */
export function readmeExcerpt(content: string, maxChars = 280): string | null {
  const withoutFences = content.replace(/```[\s\S]*?```/g, " ");
  for (const block of withoutFences.split(/\n\s*\n/)) {
    const cleaned = block
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]+>/g, " ")
      .replace(/^#+\s*/gm, "")
      .replace(/[*_`>|]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length >= 40) {
      return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 1).trimEnd()}…` : cleaned;
    }
  }
  const fallback = withoutFences.replace(/\s+/g, " ").trim();
  if (fallback.length === 0) {
    return null;
  }
  return fallback.length > maxChars ? `${fallback.slice(0, maxChars - 1).trimEnd()}…` : fallback;
}
