Server Components by default. Add "use client" only for interactivity (filters UI, dialogs) and keep those components small.
- Data access: only through packages/db query helpers. No GitHub calls, ever, from this app's request path.
- Filters and sort live in the URL (searchParams), validated with zod, so every view is linkable and cacheable.
- Public pages use ISR or fetch caching with tags (repo:{id}, home, issues). The worker triggers revalidation through /api/revalidate (secret-protected).
- Pagination is keyset-based. Page size 24 for repos, 30 for issues.
- Accessibility: semantic HTML, keyboard navigation, visible focus, color contrast AA, reduced-motion support.
- Performance budget: LCP under 2.5s on a mid-range phone over 4G, JS for the home page under 150 KB gzipped.
- No third-party trackers. Analytics only via a privacy-friendly script if added later.