import Link from "next/link";
import type { ReactNode } from "react";

interface DockItem {
  readonly href: string;
  readonly label: string;
  readonly icon: ReactNode;
}

const DOCK_ITEMS: readonly DockItem[] = [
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
];

const ADMIN_ITEM: DockItem = {
  href: "/admin",
  label: "Admin Panel",
  icon: (
    <>
      <rect x="3" y="4" width="18" height="16" />
      <path d="M9 4v16M12 9h6M12 13h6" />
    </>
  ),
};

export interface SiteDockProps {
  /** Server-rendered only for verified admins; never a security boundary. */
  readonly showAdminPanel?: boolean;
}

/**
 * Fixed bottom navigation for primary destinations, plus an admin-only
 * shortcut to the Admin Panel. The dock is a thumb-friendly shortcut, hidden
 * from print.
 */
export function SiteDock({ showAdminPanel = false }: SiteDockProps) {
  const items = showAdminPanel ? [...DOCK_ITEMS, ADMIN_ITEM] : DOCK_ITEMS;
  return (
    <nav className="site-dock" aria-label="Quick navigation">
      <ul className={showAdminPanel ? "site-dock-list site-dock-list--admin" : "site-dock-list"}>
        {items.map((item) => (
          <li
            key={item.href}
            className={item.href === ADMIN_ITEM.href ? "site-dock-admin" : undefined}
          >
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
