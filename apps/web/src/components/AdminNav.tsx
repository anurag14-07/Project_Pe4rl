import Link from "next/link";

export type AdminSection = "review" | "submissions" | "system";

const LINKS: readonly {
  readonly section: AdminSection;
  readonly href: string;
  readonly label: string;
}[] = [
  { section: "review", href: "/admin", label: "Repository review" },
  { section: "submissions", href: "/admin/submissions", label: "Submissions" },
  { section: "system", href: "/admin/system", label: "System" },
];

/** Server-rendered sub-navigation shared by /admin, /admin/submissions and /admin/system. */
export function AdminNav({
  current,
  isAdmin,
}: Readonly<{ current: AdminSection; isAdmin: boolean }>) {
  const links = isAdmin ? LINKS : LINKS.filter((item) => item.section !== "system");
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
