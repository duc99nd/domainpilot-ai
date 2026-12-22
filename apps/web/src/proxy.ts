import { NextResponse, type NextRequest } from 'next/server';

/** Security rules for pages. The API has its own in apps/api/src/common/origin.ts. */
export function proxy(request: NextRequest): NextResponse {
  // No page uses resized images, and the container does not have the library for them.
  if (request.nextUrl.pathname === '/_next/image') return new NextResponse(null, { status: 404 });

  const origin = process.env['WEB_ORIGIN'];
  const isPublic = process.env['PUBLIC_MODE'] === 'true' && Boolean(origin);

  // The host gives every service a second address. Visitors use only the one of the owner.
  if (isPublic && request.headers.get('host') !== new URL(origin!).host) {
    const target = new URL(origin!);
    target.pathname = request.nextUrl.pathname;
    target.search = request.nextUrl.search;
    return NextResponse.redirect(target, 308);
  }

  // Development needs eval for hot reloading.
  if (process.env.NODE_ENV === 'development') return NextResponse.next();

  const nonce = btoa(crypto.randomUUID());
  const policy = [
    "default-src 'self'",
    // Scripts of this app may load others: Turnstile, in the forms that need it.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'",
    'frame-src https://challenges.cloudflare.com',
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  const headers = new Headers(request.headers);
  // Next.js reads the nonce from here and puts it on its own scripts.
  headers.set('content-security-policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('content-security-policy', policy);
  if (isPublic) response.headers.set('strict-transport-security', 'max-age=31536000');
  return response;
}

export const config = { matcher: ['/((?!api/|_next/static).*)'] };
