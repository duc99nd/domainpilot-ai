import { Fragment, type ReactNode } from 'react';
import { CitationMarker } from './citation-marker';

/**
 * Minimal, safe renderer for assistant text: paragraphs, "- " lists, **bold**
 * and [n] citation markers. No HTML is ever injected.
 */
export function RichText({
  text,
  citationPrefix,
  citations,
}: {
  text: string;
  citationPrefix: string;
  /** Numbers of the sources listed below the text; other markers stay plain text. */
  citations: readonly number[];
}) {
  const blocks = text.split(/\n{2,}/).filter((b) => b.trim());
  return (
    <div className="grid gap-2 leading-relaxed">
      {blocks.map((block, i) => {
        const lines = block.split('\n');
        if (lines.every((l) => /^\s*[-•]\s+/.test(l))) {
          return (
            <ul key={i} className="ml-5 list-disc space-y-1">
              {lines.map((l, j) => (
                <li key={j}>{inline(l.replace(/^\s*[-•]\s+/, ''), citationPrefix, citations)}</li>
              ))}
            </ul>
          );
        }
        return (
          <p key={i}>
            {lines.map((l, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {inline(l, citationPrefix, citations)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

function inline(text: string, prefix: string, citations: readonly number[]): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /\*\*([^*]+)\*\*|\[(\d{1,2})\]/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) out.push(text.slice(last, match.index));
    if (match[1]) out.push(<strong key={match.index}>{match[1]}</strong>);
    else {
      const n = Number(match[2]);
      out.push(
        citations.includes(n) ? (
          <CitationMarker key={match.index} targetId={`${prefix}-${n}`} index={n} />
        ) : (
          match[0]
        ),
      );
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
