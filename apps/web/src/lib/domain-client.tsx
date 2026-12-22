'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import type { DomainId } from '@careguide/shared';
import { DOMAIN_COOKIE, domainOfUrl } from './domain';

const DomainContext = createContext<DomainId | null>(null);

/** `remembered` is the last domain of this browser, for URLs that do not name one. */
export function DomainProvider({
  remembered,
  children,
}: {
  remembered: DomainId;
  children: ReactNode;
}) {
  const [last, setLast] = useState(remembered);
  const fromUrl = domainOfUrl(usePathname(), useSearchParams());
  const domain = fromUrl ?? last;
  useEffect(() => {
    setLast(domain);
    document.cookie = `${DOMAIN_COOKIE}=${domain}; path=/; max-age=31536000; samesite=lax`;
  }, [domain]);
  return <DomainContext.Provider value={domain}>{children}</DomainContext.Provider>;
}

export function useDomain(): DomainId {
  const domain = useContext(DomainContext);
  if (!domain) throw new Error('useDomain must be used inside DomainProvider');
  return domain;
}
