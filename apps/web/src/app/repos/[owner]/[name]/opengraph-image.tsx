import { ImageResponse } from "next/og";
import { getRepoPage } from "@/lib/data";
import { formatNumber } from "@/lib/format";

export const alt = "Repository on OSQuest";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function OpenGraphImage({
  params,
}: {
  params: Promise<{ owner: string; name: string }>;
}) {
  const { owner, name } = await params;
  const repo = await getRepoPage(owner, name, { sort: "updated" });
  const title = repo?.fullName ?? `${owner}/${name}`;
  const meta = repo
    ? `${formatNumber(repo.stars)} stars · ${repo.primaryLanguage ?? "Open source"} · ${formatNumber(repo.openIssuesCount)} open issues`
    : "An open-source repository on OSQuest";

  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        padding: "72px",
        background: "#0f1319",
        color: "#e8edf5",
        fontFamily: "sans-serif",
      }}
    >
      <div style={{ fontSize: 30, color: "#3ecf8e", fontWeight: 700 }}>OSQUEST REPOSITORY</div>
      <div style={{ fontSize: 72, fontWeight: 700, lineHeight: 1.05, marginTop: 24 }}>{title}</div>
      <div style={{ fontSize: 36, color: "#a7b6ca", marginTop: 20 }}>{meta}</div>
    </div>,
    size,
  );
}
