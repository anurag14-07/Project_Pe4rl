"use client";

import { useEffect, useState } from "react";

/** Toggles data-theme on <html>; the system preference is the no-JS default. */
export function ThemeToggle() {
  const [theme, setTheme] = useState<"dark" | "light">("dark");

  useEffect(() => {
    const stored = window.localStorage.getItem("osquest-theme");
    const initial =
      stored === "light" || stored === "dark"
        ? stored
        : window.matchMedia("(prefers-color-scheme: light)").matches
          ? "light"
          : "dark";
    setTheme(initial);
    document.documentElement.dataset.theme = initial;
  }, []);

  function toggle(): void {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    window.localStorage.setItem("osquest-theme", next);
  }

  return (
    <button
      type="button"
      className="btn btn-ghost"
      onClick={toggle}
      aria-pressed={theme === "light"}
    >
      {theme === "dark" ? "Light theme" : "Dark theme"}
    </button>
  );
}
