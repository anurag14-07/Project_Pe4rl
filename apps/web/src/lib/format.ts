export function formatNumber(value: number): string {
  return new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(
    value,
  );
}

export function formatDate(value: string | Date | null): string {
  if (value === null) return "—";
  const date = value instanceof Date ? value : new Date(value);
  return new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(date);
}

/** Relative label like "3d ago"; `now` injectable for tests. */
export function relativeTime(value: string | Date | null, now: Date = new Date()): string {
  if (value === null) return "no activity recorded";
  const date = value instanceof Date ? value : new Date(value);
  const elapsedMs = now.getTime() - date.getTime();
  if (elapsedMs < 0) return "today";
  const minutes = Math.floor(elapsedMs / 60_000);
  if (minutes < 60) return minutes <= 1 ? "just now" : `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

export function repoAgeDays(createdAt: string | Date | null, now: Date = new Date()): number {
  if (createdAt === null) return 0;
  const date = createdAt instanceof Date ? createdAt : new Date(createdAt);
  return Math.max(0, Math.floor((now.getTime() - date.getTime()) / 86_400_000));
}

const LANGUAGE_CLASS: Readonly<Record<string, string>> = {
  c: "lang-c",
  "c#": "lang-csharp",
  "c++": "lang-cpp",
  clojure: "lang-clojure",
  css: "lang-css",
  dart: "lang-dart",
  elixir: "lang-elixir",
  go: "lang-go",
  haskell: "lang-haskell",
  html: "lang-html",
  java: "lang-java",
  javascript: "lang-javascript",
  julia: "lang-julia",
  kotlin: "lang-kotlin",
  lua: "lang-lua",
  php: "lang-php",
  python: "lang-python",
  r: "lang-r",
  ruby: "lang-ruby",
  rust: "lang-rust",
  scala: "lang-scala",
  shell: "lang-shell",
  svelte: "lang-svelte",
  swift: "lang-swift",
  typescript: "lang-typescript",
  vue: "lang-vue",
  zig: "lang-zig",
};

/** CSS class carrying the language dot colour; unknown languages use ink. */
export function languageColorClass(language: string | null): string {
  if (language === null) return "lang-other";
  const key = language.trim().toLowerCase();
  return LANGUAGE_CLASS[key] ?? "lang-other";
}
