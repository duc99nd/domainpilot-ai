import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startBudgetProxy } from './budget-proxy.js';

let gateway: Server;
let baseUrl: string;
let seen: Array<{ url: string; headers: IncomingHttpHeaders }>;

beforeEach(async () => {
  seen = [];
  gateway = createServer((request, response) => {
    seen.push({ url: request.url!, headers: request.headers });
    request.resume();
    response.writeHead(200, { 'content-type': 'text/event-stream' }).end('data: hello\n\n');
  });
  await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1`;
});
afterEach(() => gateway.close());

const post = (url: string) =>
  fetch(`${url}/responses`, {
    method: 'POST',
    headers: { authorization: 'Bearer placeholder' },
    body: '{}',
  });

describe('recording budget', () => {
  it('never sends more than the budget, also under concurrency', async () => {
    const proxy = await startBudgetProxy({ baseUrl, apiKey: 'test-value', maxRequests: 3 });
    const replies = await Promise.all(Array.from({ length: 8 }, () => post(proxy.url)));
    await proxy.close();
    expect(replies.filter((r) => r.status === 200)).toHaveLength(3);
    expect(replies.filter((r) => r.status === 429)).toHaveLength(5);
    expect(seen).toHaveLength(3);
    expect(proxy.audit).toMatchObject({ sent: 3, refused: 5, statuses: { 200: 3 } });
  });

  it('adds the key itself, streams the reply and keeps neither in the audit', async () => {
    const proxy = await startBudgetProxy({ baseUrl, apiKey: 'test-value', maxRequests: 1 });
    expect(await (await post(proxy.url)).text()).toBe('data: hello\n\n');
    await proxy.close();
    expect(seen[0]).toMatchObject({
      url: '/v1/responses',
      headers: { authorization: 'Bearer test-value' },
    });
    expect(JSON.stringify(proxy.audit)).not.toMatch(/test-value|hello/);
  });

  it('needs a budget', async () => {
    for (const maxRequests of [0, 1.5, Number.NaN])
      await expect(startBudgetProxy({ baseUrl, apiKey: 'x', maxRequests })).rejects.toThrow(
        'budget',
      );
  });
});
