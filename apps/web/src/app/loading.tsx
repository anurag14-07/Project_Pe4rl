const LOADING_CARDS = ["one", "two", "three", "four", "five", "six"] as const;

export default function Loading() {
  return (
    <div className="paper-home page-loading" aria-busy="true" aria-live="polite">
      <span className="visually-hidden">Loading page…</span>
      <div className="page-loading-head" aria-hidden="true">
        <span className="project-skeleton-line page-loading-kicker" />
        <span className="project-skeleton-line page-loading-title" />
        <span className="project-skeleton-line page-loading-copy" />
      </div>
      <div className="paper-repo-grid" aria-hidden="true">
        {LOADING_CARDS.map((card) => (
          <div key={card} className="project-skeleton-card">
            <span className="project-skeleton-line project-skeleton-title" />
            <span className="project-skeleton-line" />
            <span className="project-skeleton-line project-skeleton-short" />
            <span className="project-skeleton-line project-skeleton-foot" />
          </div>
        ))}
      </div>
    </div>
  );
}
