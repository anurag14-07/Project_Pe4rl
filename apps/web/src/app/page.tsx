import { pageTitle, SITE_NAME } from "@/lib/site";

export default function HomePage() {
  return (
    <main className="shell">
      <p className="eyebrow">{SITE_NAME} · foundation</p>
      <h1>{pageTitle("Open source quests")}</h1>
      <p className="lede">
        The catalog, issue claims, points and leaderboard arrive in later parts. The foundation is
        wired: web, worker, Postgres and shared packages are ready to plug in.
      </p>
    </main>
  );
}
