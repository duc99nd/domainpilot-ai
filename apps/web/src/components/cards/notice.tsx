import { CircleAlert, PhoneCall, ShieldAlert, Wrench } from 'lucide-react';
import type { NoticeData } from '@/lib/chat-types';
import { cn } from '@/lib/utils';

const STYLES: Record<NoticeData['kind'], { className: string; Icon: typeof CircleAlert }> = {
  emergency: {
    className: 'border-destructive/40 bg-destructive/10 text-destructive',
    Icon: PhoneCall,
  },
  degraded: {
    className: 'border-warning-foreground/20 bg-warning text-warning-foreground',
    Icon: Wrench,
  },
  injection: { className: 'border-border bg-muted text-foreground', Icon: ShieldAlert },
  scope: { className: 'border-border bg-muted text-foreground', Icon: CircleAlert },
  limit: { className: 'border-border bg-muted text-foreground', Icon: CircleAlert },
};

export function Notice({ data }: { data: NoticeData }) {
  const { className, Icon } = STYLES[data.kind];
  return (
    <div
      role={data.kind === 'emergency' ? 'alert' : 'status'}
      data-testid={`notice-${data.kind}`}
      className={cn('flex gap-2 rounded-lg border p-3 text-sm', className)}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <p>{data.message}</p>
    </div>
  );
}
