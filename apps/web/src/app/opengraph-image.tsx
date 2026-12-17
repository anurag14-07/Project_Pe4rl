import { ImageResponse } from "next/og";
import { SITE_NAME, SITE_TAGLINE } from "@/lib/site";

export const alt = `${SITE_NAME} — open-source quests`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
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
      <div style={{ fontSize: 28, color: "#3ecf8e", fontWeight: 700, letterSpacing: 2 }}>
        {SITE_NAME.toUpperCase()}
      </div>
      <div style={{ fontSize: 64, fontWeight: 700, lineHeight: 1.1, marginTop: 24, maxWidth: 900 }}>
        {SITE_TAGLINE}
      </div>
    </div>,
    size,
  );
}
