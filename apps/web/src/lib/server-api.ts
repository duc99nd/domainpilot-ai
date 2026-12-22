import { headers } from 'next/headers';
import { parse } from './api';

/** Server-side call for public, session-independent data (directory, knowledge, evaluations). */
export async function serverApi<T>(path: string): Promise<T> {
  const origin = process.env['API_ORIGIN'] ?? 'http://127.0.0.1:4000';
  const visitor = await headers();
  // The API checks and limits this request like one that the visitor sent through the proxy.
  const forwarded = {
    'x-forwarded-host': visitor.get('host') ?? '',
    'x-forwarded-for': visitor.get('x-forwarded-for') ?? '',
  };
  const response = await fetch(`${origin}/api${path}`, { cache: 'no-store', headers: forwarded });
  return parse<T>(response);
}
