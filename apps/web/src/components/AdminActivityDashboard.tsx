"use client";

import type { AnalyticsRange, SiteActivitySummary } from "@osquest/db";
import { useEffect, useState } from "react";

const RANGES: readonly { readonly key: AnalyticsRange; readonly label: string }[] = [
  { key: "daily", label: "Daily" },
  { key: "weekly", label: "Weekly" },
  { key: "monthly", label: "Monthly" },
  { key: "all", label: "All-time" },
];

const RANGE_LABEL: Record<AnalyticsRange, string> = {
  daily: "Last 24 hours",
  weekly: "Last 7 days",
  monthly: "Last 30 days",
  all: "All time",
};

const POLL_MS = 10_000;
const NUMBER_FORMAT = new Intl.NumberFormat("en-US");

function formatUtcTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "just now";
  return `${date.toISOString().slice(11, 19)} UTC`;
}

function sparklinePath(values: readonly number[], width: number, height: number): string {
  const max = Math.max(1, ...values);
  const count = values.length;
  if (count === 0) return `M 0 ${height} L ${width} ${height}`;
  const points = values.map((value, index) => {
    const x = count === 1 ? width / 2 : (index / (count - 1)) * width;
    const y = height - (value / max) * (height - 4) - 2;
    return `${x.toFixed(2)} ${y.toFixed(2)}`;
  });
  return `M ${points.join(" L ")}`;
}

function Sparkline({ values }: Readonly<{ values: readonly number[] }>) {
  const line = sparklinePath(values, 120, 36);
  const area = `${line} L 120 36 L 0 36 Z`;
  return (
    <svg
      className="activity-sparkline"
      viewBox="0 0 120 36"
      preserveAspectRatio="none"
      aria-hidden="true"
      focusable="false"
    >
      <path className="activity-sparkline-area" d={area} />
      <path className="activity-sparkline-line" d={line} />
    </svg>
  );
}

interface ActivityResponse {
  readonly ok?: boolean;
  readonly activity?: SiteActivitySummary;
}

export function AdminActivityDashboard({ initial }: Readonly<{ initial: SiteActivitySummary }>) {
  const [range, setRange] = useState<AnalyticsRange>(initial.range);
  const [activity, setActivity] = useState<SiteActivitySummary>(initial);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load(): Promise<void> {
      setRefreshing(true);
      try {
        const response = await fetch(`/api/admin/activity?range=${range}`, {
          cache: "no-store",
          headers: { accept: "application/json" },
          credentials: "same-origin",
        });
        const payload = (await response.json()) as ActivityResponse;
        if (!response.ok || payload.ok !== true || payload.activity === undefined) {
          throw new Error(`activity request failed (${response.status})`);
        }
        if (!cancelled) {
          setActivity(payload.activity);
          setError(null);
        }
      } catch {
        if (!cancelled) setError("Could not refresh site activity. Retrying in 10 seconds.");
      } finally {
        if (!cancelled) setRefreshing(false);
      }
    }
    void load();
    const timer = window.setInterval(() => {
      void load();
    }, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [range]);

  const uniqueSeries = activity.series.map((bucket) => bucket.uniqueVisitors);
  const pageViewSeries = activity.series.map((bucket) => bucket.pageViews);
  const cards = [
    {
      key: "active",
      label: "Active now",
      value: activity.activeNow,
      hint: "Visitors in the last 5 minutes",
      series: uniqueSeries,
      live: true,
    },
    {
      key: "unique",
      label: "Unique visitors",
      value: activity.uniqueVisitors,
      hint: RANGE_LABEL[activity.range],
      series: uniqueSeries,
      live: false,
    },
    {
      key: "returning",
      label: "Returning",
      value: activity.returningVisitors,
      hint: "Visited on 2+ separate days",
      series: uniqueSeries,
      live: false,
    },
    {
      key: "views",
      label: "Page views",
      value: activity.pageViews,
      hint: RANGE_LABEL[activity.range],
      series: pageViewSeries,
      live: false,
    },
  ] as const;

  return (
    <section className="activity-dashboard" aria-labelledby="activity-overview-heading">
      <div className="activity-dashboard-head">
        <div>
          <h2 id="activity-overview-heading">Live overview</h2>
          <p className="admin-hint">
            First-party page views only, no cookies or third-party trackers. Refreshes every 10
            seconds.
          </p>
        </div>
        <div className="activity-dashboard-controls">
          <fieldset className="activity-range-tabs">
            <legend className="visually-hidden">Activity range</legend>
            {RANGES.map((item) => (
              <button
                key={item.key}
                type="button"
                className={`activity-range-tab${range === item.key ? " is-active" : ""}`}
                aria-pressed={range === item.key}
                onClick={() => setRange(item.key)}
              >
                {item.label}
              </button>
            ))}
          </fieldset>
          <p className="activity-updated mono" aria-live="polite">
            {refreshing ? "Refreshing…" : `Updated ${formatUtcTime(activity.generatedAt)}`}
          </p>
        </div>
      </div>

      {error !== null ? (
        <p className="activity-error" role="status">
          {error}
        </p>
      ) : null}

      <div className="activity-card-grid">
        {cards.map((card) => (
          <article key={card.key} className="activity-card" aria-label={card.label}>
            <div className="activity-card-head">
              <h3>
                {card.live ? <span className="activity-live-dot" aria-hidden="true" /> : null}
                {card.label}
              </h3>
            </div>
            <p className="activity-card-value">{NUMBER_FORMAT.format(card.value)}</p>
            <p className="activity-card-hint">{card.hint}</p>
            <Sparkline values={card.series} />
          </article>
        ))}
      </div>
    </section>
  );
}
