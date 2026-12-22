import 'server-only';
import { cookies } from 'next/headers';
import type { DomainId } from '@careguide/shared';
import { DEFAULT_DOMAIN, DOMAIN_COOKIE, domainOfUrl, parseDomain } from './domain';

export async function rememberedDomain(): Promise<DomainId> {
  return parseDomain((await cookies()).get(DOMAIN_COOKIE)?.value) ?? DEFAULT_DOMAIN;
}

/** The domain of a page that both assistants share, by the same rule as the browser. */
export async function pageDomain(
  pathname: string,
  searchParams: Promise<Record<string, string | string[] | undefined>>,
): Promise<DomainId> {
  const params = await searchParams;
  const get = (name: string) => {
    const value = params[name];
    return (Array.isArray(value) ? value[0] : value) ?? null;
  };
  return domainOfUrl(pathname, { get }) ?? (await rememberedDomain());
}
