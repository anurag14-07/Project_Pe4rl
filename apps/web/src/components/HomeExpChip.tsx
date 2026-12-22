import { ExpChip } from "@/components/ExpChip";
import { getViewerSafe } from "@/lib/viewer";

/** Home hero EXP chip, streamed in after the hero copy is already visible. */
export async function HomeExpChip() {
  const viewer = await getViewerSafe().catch(() => null);
  if (viewer === null) return null;
  return <ExpChip viewer={viewer} />;
}
