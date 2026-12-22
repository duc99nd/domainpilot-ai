/**
 * Loaded with `node --import` before the CLI starts: replaces `fetch`, so nothing
 * leaves the machine. Every attempted request is appended to FETCH_LOG.
 */
/* global Request, Response, URL, process */
import { appendFileSync } from 'node:fs';

const log = process.env.FETCH_LOG;
const dailyQuota = Number(process.env.FAKE_DAILY_QUOTA ?? Infinity);
let sent = 0;

const usageMetadata = { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 };
const reply = (parts) => ({
  candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }],
  usageMetadata,
});
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  appendFileSync(log, `${url.hostname}\n`);
  if (url.hostname !== 'generativelanguage.googleapis.com')
    throw new Error(`Unexpected request to ${url.hostname}`);
  sent += 1;
  if (sent > dailyQuota) {
    const violations = [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }];
    const details = [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations }];
    return json({ error: { code: 429, message: 'Quota exceeded', details } }, 429);
  }
  if (url.pathname.includes('stream'))
    return new Response(`data: ${JSON.stringify(reply([{ text: 'Rehearsal [1].' }]))}\r\n\r\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  const user = JSON.parse(init.body).contents.at(-1).parts[0].text;
  const functionCall = { name: 'searchKnowledgeBase', args: { query: user.slice(0, 200) } };
  return json(reply([{ functionCall }]));
};
