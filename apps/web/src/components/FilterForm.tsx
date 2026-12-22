"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, type ReactNode, useEffect, useRef, useTransition } from "react";

const SEARCH_DEBOUNCE_MS = 320;

/**
 * Progressive-enhancement filter form: a plain GET form without JS; with JS it
 * intercepts submit/change and router.replace()s with startTransition, showing
 * an updating state (aria-busy) while navigating. Selects/checkboxes apply
 * immediately; search inputs debounce briefly so typing stays responsive.
 * Cursor params are dropped on filter changes (pagination starts over).
 */
export function FilterForm({
  action,
  children,
  className,
}: Readonly<{ action: string; children: ReactNode; className?: string }>) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    return () => {
      if (debounceRef.current !== null) clearTimeout(debounceRef.current);
    };
  }, []);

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

  function scheduleSubmit(form: HTMLFormElement): void {
    if (debounceRef.current !== null) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      submit(form);
    }, SEARCH_DEBOUNCE_MS);
  }

  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (debounceRef.current !== null) clearTimeout(debounceRef.current);
    submit(event.currentTarget);
  }

  function onChange(event: FormEvent<HTMLFormElement>): void {
    const target = event.target as HTMLElement;
    const tag = target.tagName;
    if (
      tag === "SELECT" ||
      (tag === "INPUT" && ["radio", "checkbox"].includes((target as HTMLInputElement).type))
    ) {
      if (debounceRef.current !== null) clearTimeout(debounceRef.current);
      submit(event.currentTarget);
    }
  }

  function onInput(event: FormEvent<HTMLFormElement>): void {
    const target = event.target as HTMLInputElement;
    if (target.tagName === "INPUT" && target.type === "search") {
      const form = formRef.current ?? event.currentTarget;
      scheduleSubmit(form);
    }
  }

  return (
    <div className={className} aria-busy={pending || undefined}>
      <form
        ref={formRef}
        action={action}
        method="get"
        onSubmit={onSubmit}
        onChange={onChange}
        onInput={onInput}
        className="filter-form"
      >
        {children}
        <button type="submit" className="btn btn-primary" disabled={pending}>
          {pending ? "Applying…" : "Apply filters"}
        </button>
      </form>
      <p
        className={pending ? "filter-pending is-visible" : "filter-pending"}
        role="status"
        aria-live="polite"
      >
        {pending ? "Updating results…" : ""}
      </p>
    </div>
  );
}
