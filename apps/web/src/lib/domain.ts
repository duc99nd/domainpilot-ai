import { DOMAIN_IDS, type DomainId } from '@careguide/shared';

/**
 * Which assistant a page shows. The URL decides; the cookie only remembers the last
 * choice for pages that both assistants share. It is a display preference: the API
 * checks the owner and the domain of every record itself.
 */
export const DOMAIN_COOKIE = 'dp_domain';
export const DEFAULT_DOMAIN: DomainId = 'healthcare';

export function parseDomain(value: string | null | undefined): DomainId | null {
  return DOMAIN_IDS.find((id) => id === value) ?? null;
}

const PATHS: ReadonlyArray<[string, DomainId]> = [
  ['/providers', 'healthcare'],
  ['/appointments', 'healthcare'],
  ['/store', 'store'],
];

/** The domain a URL stands for, or null when it does not say. */
export function domainOfUrl(
  pathname: string,
  params: Pick<URLSearchParams, 'get'>,
): DomainId | null {
  const owner = PATHS.find(([path]) => pathname === path || pathname.startsWith(`${path}/`));
  if (owner) return owner[1];
  const requested = parseDomain(params.get('domain'));
  if (requested) return requested;
  // Links to documents from before the store existed carry no domain.
  return pathname === '/sources' && params.get('doc') ? DEFAULT_DOMAIN : null;
}

export const assistantHref = (domain: DomainId, conversationId?: string) =>
  `/assistant?domain=${domain}${conversationId ? `&c=${conversationId}` : ''}`;

export const sourceHref = (domain: DomainId, documentId?: string) =>
  `/sources?domain=${domain}${documentId ? `&doc=${encodeURIComponent(documentId)}` : ''}`;
