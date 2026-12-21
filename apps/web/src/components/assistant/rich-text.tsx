import { Fragment, type ReactNode } from 'react';

/**
 * Minimal, safe renderer for assistant text: paragraphs, "- " lists, **bold**
 * and [n] citation markers. No HTML is ever injected.
 */
export function RichText({
  text,
  citationPrefix,
  maxCitation,
}: {
  text: string;
  citationPrefix: string;
  maxCitation: number;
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
                <li key={j}>{inline(l.replace(/^\s*[-•]\s+/, ''), citationPrefix, maxCitation)}</li>
              ))}
            </ul>
          );
        }
        return (
          <p key={i}>
            {lines.map((l, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {inline(l, citationPrefix, maxCitation)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

function inline(text: string, prefix: string, max: number): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /\*\*([^*]+)\*\*|\[(\d{1,2})\]/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) out.push(text.slice(last, match.index));
    if (match[1]) out.push(<strong key={match.index}>{match[1]}</strong>);
    else {
      const n = Number(match[2]);
      out.push(
        n >= 1 && n <= max ? (
          <a
            key={match.index}
            href={`#${prefix}-${n}`}
            className="mx-0.5 inline-flex size-4 -translate-y-1 items-center justify-center rounded bg-primary/10 align-baseline text-[10px] font-semibold text-primary no-underline hover:bg-primary/20"
            aria-label={`Source ${n}`}
          >
            {n}
          </a>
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
