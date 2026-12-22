import { HeartPulse, ShoppingBag } from 'lucide-react';

/** Kept out of the client components so that server-rendered pages can use it as well. */
export const DOMAIN_ICONS = { healthcare: HeartPulse, store: ShoppingBag } as const;
