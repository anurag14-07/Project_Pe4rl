import { permanentRedirect } from "next/navigation";
import { parseRepoCatalogParams, repoCatalogHref, type SearchParamsInput } from "@/lib/filters";

/**
 * The catalog now lives at `/projects`. Keep old catalog links working with a
 * permanent redirect that preserves every recognized filter, including cursor.
 * Repository detail routes remain at `/repos/[owner]/[name]`.
 */
export default async function ReposRedirectPage({
  searchParams,
}: Readonly<{ searchParams: Promise<SearchParamsInput> }>) {
  const params = parseRepoCatalogParams(await searchParams);
  permanentRedirect(repoCatalogHref(params));
}
