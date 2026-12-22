const LOADING_CARDS = ["one", "two", "three", "four"] as const;

export default function AdminLoading() {
  return (
    <div className="shell page-admin-loading" aria-busy="true" aria-live="polite">
      <span className="visually-hidden">Loading admin console…</span>
      <div className="admin-loading-shell" aria-hidden="true">
        <span className="project-skeleton-line page-loading-kicker" />
        <span className="project-skeleton-line page-loading-title" />
        <div className="admin-loading-cards">
          {LOADING_CARDS.map((card) => (
            <span key={card} className="admin-loading-card" />
          ))}
        </div>
        <span className="admin-loading-panel" />
      </div>
    </div>
  );
}
