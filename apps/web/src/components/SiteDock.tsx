import Link from "next/link";

const DOCK_ITEMS = [
  {
    href: "/",
    label: "Home",
    icon: <path d="M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z" />,
  },
  {
    href: "/repos",
    label: "Repos",
    icon: (
      <>
        <rect x="3" y="3" width="7" height="7" />
        <rect x="14" y="3" width="7" height="7" />
        <rect x="3" y="14" width="7" height="7" />
        <rect x="14" y="14" width="7" height="7" />
      </>
    ),
  },
  {
    href: "/issues",
    label: "Issues",
    icon: (
      <>
        <path d="M4 6h16M4 12h16M4 18h10" />
      </>
    ),
  },
  {
    href: "/leaderboard",
    label: "Leaderboard",
    icon: (
      <>
        <path d="M4 20V10h4v10M10 20V4h4v16M16 20v-7h4v7" />
      </>
    ),
  },
  {
    href: "/points",
    label: "Points",
    icon: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v10M9 9.5h4.5a2 2 0 0 1 0 4H9" />
      </>
    ),
  },
] as const;

/**
 * Fixed bottom navigation for primary destinations. The header keeps the full
 * sitemap; the dock is a thumb-friendly shortcut, hidden from print.
 */
export function SiteDock() {
  return (
    <nav className="site-dock" aria-label="Quick navigation">
      <ul className="site-dock-list">
        {DOCK_ITEMS.map((item) => (
          <li key={item.href}>
            <Link className="dock-link" href={item.href}>
              <svg
                className="dock-icon"
                viewBox="0 0 24 24"
                width="20"
                height="20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="square"
                strokeLinejoin="miter"
                aria-hidden="true"
                focusable="false"
              >
                {item.icon}
              </svg>
              <span className="dock-label mono">{item.label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
