import type { Metadata } from "next";
import type { ReactNode } from "react";
import { readRulesMarkdown } from "@/lib/rules";
import { canonicalUrl, pageTitle } from "@/lib/site";

export const metadata: Metadata = {
  title: pageTitle("How points work"),
  description:
    "Difficulty tiers, points, caps, reversals, trending and tiers — the full OSQuest rules.",
  alternates: { canonical: canonicalUrl("/how-points-work") },
};

/** Minimal inline formatting for trusted local markdown: **bold** and `code`. */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter((part) => part.length > 0);
  return parts.map((part, index) => {
    const key = `${keyPrefix}-${index}`;
    if (part.startsWith("**") && part.endsWith("**")) {
      return <strong key={key}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return <code key={key}>{part.slice(1, -1)}</code>;
    }
    return <span key={key}>{part}</span>;
  });
}

function RulesContent({ markdown }: Readonly<{ markdown: string }>) {
  const lines = markdown.split("\n");
  const blocks: ReactNode[] = [];
  let paragraph: string[] = [];
  let listItems: string[] | null = null;
  let inFence = false;
  let fenceLines: string[] = [];

  function flushParagraph(): void {
    if (paragraph.length === 0) return;
    const text = paragraph.join(" ").trim();
    paragraph = [];
    if (text.length > 0) {
      blocks.push(<p key={`p-${blocks.length}`}>{renderInline(text, `p-${blocks.length}`)}</p>);
    }
  }

  function flushList(): void {
    if (listItems === null || listItems.length === 0) return;
    const items = listItems;
    listItems = null;
    blocks.push(
      <ul key={`ul-${blocks.length}`}>
        {items.map((item, index) => {
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: static markdown list, never reordered; index disambiguates repeated item text
            <li key={`${index}-${item}`}>{renderInline(item, `li-${blocks.length}-${index}`)}</li>
          );
        })}
      </ul>,
    );
  }

  for (const line of lines) {
    if (line.startsWith("```")) {
      if (inFence) {
        blocks.push(<pre key={`pre-${blocks.length}`}>{fenceLines.join("\n")}</pre>);
        fenceLines = [];
        inFence = false;
      } else {
        flushParagraph();
        flushList();
        inFence = true;
      }
      continue;
    }
    if (inFence) {
      fenceLines.push(line);
      continue;
    }
    if (line.startsWith("# ")) {
      flushParagraph();
      flushList();
      continue; // page provides its own H1
    }
    if (line.startsWith("## ")) {
      flushParagraph();
      flushList();
      blocks.push(
        <h2 key={`h2-${blocks.length}`}>{renderInline(line.slice(3), `h-${blocks.length}`)}</h2>,
      );
      continue;
    }
    if (line.startsWith("### ")) {
      flushParagraph();
      flushList();
      blocks.push(
        <h3 key={`h3-${blocks.length}`}>{renderInline(line.slice(4), `h-${blocks.length}`)}</h3>,
      );
      continue;
    }
    if (line.startsWith("|")) {
      flushParagraph();
      flushList();
      blocks.push(<pre key={`table-${blocks.length}`}>{line}</pre>);
      continue;
    }
    const listMatch = /^\s*(?:-|\d+\.)\s+(.*)$/.exec(line);
    if (listMatch !== null) {
      flushParagraph();
      listItems ??= [];
      listItems.push(listMatch[1] ?? "");
      continue;
    }
    if (line.trim().length === 0) {
      flushParagraph();
      flushList();
      continue;
    }
    paragraph.push(line.trim());
  }
  flushParagraph();
  flushList();
  if (inFence && fenceLines.length > 0) {
    blocks.push(<pre key="pre-final">{fenceLines.join("\n")}</pre>);
  }
  return <>{blocks}</>;
}

export default async function HowPointsWorkPage() {
  const markdown = await readRulesMarkdown();
  return (
    <div className="shell prose">
      <h1>How points work</h1>
      <RulesContent markdown={markdown} />
    </div>
  );
}
