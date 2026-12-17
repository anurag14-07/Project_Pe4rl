"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, type ReactNode, useTransition } from "react";

/**
 * Progressive-enhancement filter form: a plain GET form without JS; with JS it
 * intercepts submit/change and router.replace()s with startTransition, showing
 * a skeleton (aria-busy) while navigating. Cursor params are dropped on filter
 * changes (pagination starts over), handled server-side per page.
 */
export function FilterForm({
  action,
  children,
  className,
}: Readonly<{ action: string; children: ReactNode; className?: string }>) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function submit(form: HTMLFormElement): void {
    const params = new URLSearchParams();
    for (const [key, value] of new FormData(form).entries()) {
      if (typeof value === "string" && value.length > 0) {
        params.set(key, value);
      }
    }
    params.delete("cursor");
    const query = params.toString();
    startTransition(() => {
      router.replace(query.length > 0 ? `${action}?${query}` : action, { scroll: false });
    });
  }

  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    submit(event.currentTarget);
  }

  function onChange(event: FormEvent<HTMLFormElement>): void {
    const target = event.target as HTMLElement;
    const tag = target.tagName;
    if (
      tag === "SELECT" ||
      (tag === "INPUT" && ["radio", "checkbox"].includes((target as HTMLInputElement).type))
    ) {
      submit(event.currentTarget);
    }
  }

  return (
    <div className={className} aria-busy={pending || undefined}>
      <form
        action={action}
        method="get"
        onSubmit={onSubmit}
        onChange={onChange}
        className="filter-form"
      >
        {children}
        <button type="submit" className="btn btn-primary" disabled={pending}>
          {pending ? "Applying…" : "Apply filters"}
        </button>
      </form>
      {pending ? (
        <div className="skeleton-stack" aria-hidden="true">
          <div className="skeleton" />
          <div className="skeleton" />
          <div className="skeleton" />
        </div>
      ) : null}
    </div>
  );
}
