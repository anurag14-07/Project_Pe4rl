"use client";

import { type KeyboardEvent, type ReactNode, useId, useRef, useState } from "react";

const TABS = ["repos", "overview"] as const;
type HomeTab = (typeof TABS)[number];

const TAB_LABELS: Readonly<Record<HomeTab, string>> = {
  repos: "REPOS",
  overview: "OVERVIEW",
};

interface HomeSwitcherProps {
  readonly repos: ReactNode;
  readonly overview: ReactNode;
  readonly initialTab?: HomeTab;
}

/**
 * REPOS / OVERVIEW switcher on the home page. Both panels are rendered on the
 * server and passed in as children, so the default REPOS view is in the
 * server HTML and works for crawlers; the client only toggles visibility and
 * keyboard focus.
 */
export function HomeSwitcher({ repos, overview, initialTab = "repos" }: HomeSwitcherProps) {
  const [activeTab, setActiveTab] = useState<HomeTab>(initialTab);
  const baseId = useId();
  const tabRefs = useRef<Record<HomeTab, HTMLButtonElement | null>>({
    repos: null,
    overview: null,
  });

  function selectTab(next: HomeTab, focus = false): void {
    setActiveTab(next);
    if (focus) tabRefs.current[next]?.focus();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, current: HomeTab): void {
    if (
      event.key !== "ArrowLeft" &&
      event.key !== "ArrowRight" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    event.preventDefault();
    const currentIndex = TABS.indexOf(current);
    let nextIndex = currentIndex;
    if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + TABS.length) % TABS.length;
    if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % TABS.length;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = TABS.length - 1;
    const next = TABS[nextIndex] ?? "repos";
    selectTab(next, true);
  }

  const panels: Readonly<Record<HomeTab, ReactNode>> = {
    repos,
    overview,
  };

  return (
    <section className="home-switcher" aria-label="Home content">
      <div className="switcher-bar">
        <div className="switcher-tabs" role="tablist" aria-label="Home view">
          {TABS.map((tab) => {
            const selected = tab === activeTab;
            return (
              <button
                key={tab}
                ref={(element) => {
                  tabRefs.current[tab] = element;
                }}
                type="button"
                role="tab"
                id={`${baseId}-tab-${tab}`}
                className={selected ? "switcher-tab is-active" : "switcher-tab"}
                aria-selected={selected}
                aria-controls={`${baseId}-panel-${tab}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => selectTab(tab)}
                onKeyDown={(event) => handleKeyDown(event, tab)}
              >
                <span className="switcher-tab-index mono" aria-hidden="true">
                  0{TABS.indexOf(tab) + 1}
                </span>
                <span className="switcher-tab-label mono">{TAB_LABELS[tab]}</span>
              </button>
            );
          })}
        </div>
        <p className="switcher-caption mono" aria-hidden="true">
          hand-picked / open source
        </p>
      </div>

      {TABS.map((tab) => (
        <div
          key={tab}
          id={`${baseId}-panel-${tab}`}
          className="switcher-panel"
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-${tab}`}
          hidden={tab !== activeTab}
        >
          {panels[tab]}
        </div>
      ))}
    </section>
  );
}
