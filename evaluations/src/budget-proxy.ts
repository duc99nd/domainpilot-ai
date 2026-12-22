import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { parseGatewayUrl } from '@careguide/ai';

export interface BudgetAudit {
  host: string;
  maxRequests: number;
  /** Requests passed on to the paid service. Each may be charged, whatever its status. */
  sent: number;
  /** Requests refused here because the budget was used up. Never sent. */
  refused: number;
  statuses: Record<string, number>;
}

/**
 * A loopback stand-in for a paid gateway, for recordings. It passes on at most
 * `maxRequests` requests, never retries and never follows a redirect. Only this process
 * holds the key; the API behind it gets a placeholder. Counts are kept, contents are not.
 */
export async function startBudgetProxy(options: {
  baseUrl: string;
  apiKey: string;
  maxRequests: number;
}) {
  const base = parseGatewayUrl(options.baseUrl);
  const { maxRequests } = options;
  if (!Number.isInteger(maxRequests) || maxRequests < 1)
    throw new Error('The request budget must be a positive whole number');
  const audit: BudgetAudit = { host: base.host, maxRequests, sent: 0, refused: 0, statuses: {} };

  const server = createServer((request, response) => {
    const fail = (status: number, message: string) =>
      response
        .writeHead(status, { 'content-type': 'application/json' })
        .end(JSON.stringify({ error: { message, code: 'local_budget' } }));
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      if (request.method !== 'POST') return fail(405, 'Only model requests are passed on');
      // Counted before sending, so parallel requests cannot share the last one.
      if (audit.sent >= maxRequests) {
        audit.refused += 1;
        return fail(429, 'The recording budget is used up');
      }
      audit.sent += 1;
      const path = request.url!.replace(/^\/+/, '');
      const upstream = await fetch(`${base.href.replace(/\/$/, '')}/${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: request.headers.accept ?? '*/*',
          authorization: `Bearer ${options.apiKey}`,
        },
        body: Buffer.concat(chunks),
        redirect: 'error',
      });
      audit.statuses[upstream.status] = (audit.statuses[upstream.status] ?? 0) + 1;
      response.writeHead(upstream.status, {
        'content-type': upstream.headers.get('content-type') ?? 'application/json',
      });
      if (upstream.body) Readable.fromWeb(upstream.body as never).pipe(response);
      else response.end();
    })().catch(() => {
      audit.statuses['failed'] = (audit.statuses['failed'] ?? 0) + 1;
      if (!response.headersSent) fail(502, 'The gateway could not be reached');
      else response.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    audit,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
