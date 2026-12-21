import { initials } from '@/lib/format';
import { cn } from '@/lib/utils';

export function ProviderAvatar({
  name,
  hue,
  className,
}: {
  name: string;
  hue: number;
  className?: string;
}) {
  return (
    <div
      aria-hidden
      className={cn(
        'flex size-11 shrink-0 items-center justify-center rounded-full text-sm font-semibold',
        className,
      )}
      style={{ backgroundColor: `oklch(0.93 0.05 ${hue})`, color: `oklch(0.35 0.08 ${hue})` }}
    >
      {initials(name)}
    </div>
  );
}
