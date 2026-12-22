import Link from "next/link";

export type AdminSection =
  "overview" | "review" | "submissions" | "users" | "activity" | "messages" | "system";

const LINKS: readonly {
  readonly section: AdminSection;
  readonly href: string;
  readonly label: string;
  readonly adminOnly?: true;
}[] = [
  { section: "overview", href: "/admin", label: "Overview", adminOnly: true },
  { section: "review", href: "/admin/review", label: "Repository review", adminOnly: true },
  { section: "submissions", href: "/admin/submissions", label: "Recommendations" },
  { section: "users", href: "/admin/users", label: "Users & sessions", adminOnly: true },
  { section: "activity", href: "/admin/activity", label: "Site activity", adminOnly: true },
  { section: "messages", href: "/admin/messages", label: "Messages", adminOnly: true },
  { section: "system", href: "/admin/system", label: "System", adminOnly: true },
];

/** Server-rendered sub-navigation shared by the admin screens. */
export function AdminNav({
  current,
  isAdmin,
}: Readonly<{ current: AdminSection; isAdmin: boolean }>) {
  const links = isAdmin ? LINKS : LINKS.filter((item) => item.adminOnly !== true);
  return (
    <nav className="admin-subnav" aria-label="Admin sections">
      {links.map((item) => (
        <Link
          key={item.section}
          href={item.href}
          aria-current={item.section === current ? "page" : undefined}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}
