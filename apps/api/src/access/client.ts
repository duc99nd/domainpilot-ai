import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { Request } from 'express';

/** Who a request comes from, as far as that can be known, without storing an address. */
export interface ClientId {
  /** Pseudonym that changes every UTC day; `shared` when the address cannot be verified. */
  ipId: string;
  verified: boolean;
}

export const SHARED_CLIENT: ClientId = { ipId: 'shared', verified: false };

/**
 * The address added by the outermost trusted proxy. Each proxy appends the peer it saw, so
 * with N trusted proxies it is the Nth entry from the right. Everything further left was
 * written by the visitor and proves nothing.
 */
export function clientAddress(forwardedFor: string | undefined, hops: number): string | null {
  if (hops < 1 || !forwardedFor) return null;
  const entries = forwardedFor.split(',').map((entry) => entry.trim());
  const address = entries[entries.length - hops]?.replace(/^::ffff:(?=\d+\.)/i, '');
  if (!address || !isIP(address)) return null;
  if (isIP(address) === 4) return address;
  // One household or server usually owns a whole /64 of IPv6 addresses.
  const [head = '', tail = ''] = address.split('::');
  const left = head.split(':').filter(Boolean);
  const right = tail.split(':').filter(Boolean);
  const zeros = Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0');
  const groups = [...left, ...zeros, ...right].slice(0, 4);
  return groups.map((group) => parseInt(group, 16).toString(16)).join(':');
}

export function clientId(req: Request, hops: number, secret: string, now = new Date()): ClientId {
  const header = req.headers['x-forwarded-for'];
  const address = clientAddress(Array.isArray(header) ? header.join(',') : header, hops);
  if (!address) return SHARED_CLIENT;
  const day = now.toISOString().slice(0, 10);
  const mac = createHmac('sha256', secret).update(`client:${day}:${address}`).digest('base64url');
  return { ipId: mac.slice(0, 22), verified: true };
}

export const csrfToken = (userId: string, secret: string) =>
  createHmac('sha256', secret).update(`csrf:${userId}`).digest('base64url');

export function isCsrfToken(value: unknown, userId: string, secret: string): boolean {
  if (typeof value !== 'string') return false;
  const expected = Buffer.from(csrfToken(userId, secret));
  const given = Buffer.from(value);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Who asks: the anonymous session and the pseudonym of its network. */
export interface Visitor {
  userId: string;
  client: ClientId;
}
