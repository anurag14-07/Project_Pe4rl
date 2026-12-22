"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/**
 * Restarts the CSS page-enter animation on pathname changes only. Filter,
 * tab and pagination query updates keep the same pathname, so they never
 * replay the entrance animation or remount the current page.
 */
export function PageEnter({ children }: Readonly<{ children: ReactNode }>) {
  const pathname = usePathname();
  return (
    <div key={pathname} className="page-enter" data-page-enter={pathname}>
      {children}
    </div>
  );
}
