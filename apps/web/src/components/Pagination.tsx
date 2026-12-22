import Link from "next/link";
import { pageHref } from "../lib/filters";

interface PaginationProps {
  readonly path: string;
  readonly params: Readonly<Record<string, string | number | boolean | undefined>>;
  readonly nextCursor: string | null;
  /** Show a link back to the unfiltered first page when a cursor is active. */
  readonly hasPrevious?: boolean;
}

export function Pagination({ path, params, nextCursor, hasPrevious = false }: PaginationProps) {
  if (nextCursor === null && !hasPrevious) return null;
  return (
    <nav className="pagination" aria-label="Pagination">
      {hasPrevious ? (
        <Link className="btn" href={pageHref(path, params, null)} rel="prev">
          First page
        </Link>
      ) : null}
      {nextCursor !== null ? (
        <Link className="btn" href={pageHref(path, params, nextCursor)} rel="next">
          Next page
        </Link>
      ) : null}
    </nav>
  );
}
