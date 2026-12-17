import Link from "next/link";
import { pageHref } from "../lib/filters";

interface PaginationProps {
  readonly path: string;
  readonly params: Readonly<Record<string, string | number | boolean | undefined>>;
  readonly nextCursor: string | null;
}

export function Pagination({ path, params, nextCursor }: PaginationProps) {
  if (nextCursor === null) return null;
  return (
    <nav className="pagination" aria-label="Pagination">
      <Link className="btn" href={pageHref(path, params, nextCursor)} rel="next">
        Next page
      </Link>
    </nav>
  );
}
