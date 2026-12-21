import { TriangleAlert } from 'lucide-react';

export function DemoNotice({ text }: { text: string }) {
  return (
    <div
      role="note"
      data-testid="demo-notice"
      className="border-b border-warning-foreground/15 bg-warning text-warning-foreground"
    >
      <p className="mx-auto flex max-w-7xl items-start gap-2 px-4 py-2 text-xs leading-5 sm:items-center sm:text-sm">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 sm:mt-0" aria-hidden />
        <span>{text}</span>
      </p>
    </div>
  );
}
