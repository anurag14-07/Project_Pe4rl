import type { MetadataRoute } from "next";
import { canonicalUrl } from "@/lib/site";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/api/", "/admin"],
    },
    sitemap: [canonicalUrl("/sitemap/repos.xml"), canonicalUrl("/sitemap/issues.xml")],
  };
}
